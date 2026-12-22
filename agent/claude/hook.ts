// Claude Code runs this when something happens in one of its sessions (link.ts puts it in Claude Code's settings).
// It passes on the little the phone shows, one line at most, and gets out of the way: it prints nothing, decides
// nothing, and ends quietly when DeskDeck isn't running. It imports nothing from the rest of DeskDeck, to start fast.
//   node hook.ts [port]      with the event as JSON on stdin

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

/** What happened, in DeskDeck's words. */
export type HookEvent =
  /** You sent a prompt: Claude is at work. */
  | "prompt"
  /** Claude wants an answer. You may be right there, so nothing calls for you yet. */
  | "ask"
  /** The question has been on screen for a while and nobody has typed. */
  | "waiting"
  /** Everything asked so far has been answered: the tools ran, or you said no. */
  | "answered"
  /** The turn is over, but subagents are still at it and Claude goes on when they report back. */
  | "paused"
  | "done"
  | "stopped"
  | "interrupted"
  | "end";

export interface HookMessage {
  session: string;
  name: string;
  event: HookEvent;
  /** Who in the session: the main conversation or one of its subagents. */
  who: string;
  /** For "ask": a yes or no to something, or a question with its own answers. */
  question?: boolean;
  what?: string;
  /** Epoch ms when this happened: hooks run side by side and can arrive out of order. */
  at: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string => (typeof v === "string" ? v : "");

const MAX_LINE = 120;

/** The first line with anything on it, short enough for a phone. */
export function oneLine(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  return line.length > MAX_LINE ? `${line.slice(0, MAX_LINE - 1).trimEnd()}…` : line;
}

/** Works for Windows and WSL paths alike, wherever this runs. */
const lastPart = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? "";

/** What Claude wants to do, the way you would say it. */
export function describeAsk(tool: string, input: Obj): { what: string; question: boolean } {
  if (tool === "AskUserQuestion") {
    const first = Array.isArray(input.questions) ? obj(input.questions[0]) : {};
    return { what: oneLine(str(first.question)) || "Has a question", question: true };
  }
  if (tool === "ExitPlanMode") return { what: "Its plan is ready to read", question: true };
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  const what =
    tool === "Bash" || tool === "PowerShell"
      ? oneLine(str(input.description)) || `Run ${oneLine(str(input.command))}`
      : tool === "Edit" || tool === "Write" || tool === "NotebookEdit"
        ? `Change ${lastPart(str(input.file_path) || str(input.notebook_path)) || "a file"}`
        : tool === "WebFetch"
          ? `Open ${URL.canParse(str(input.url)) ? new URL(str(input.url)).hostname : "a web page"}`
          : mcp
            ? `Use ${mcp[2]!.replaceAll("_", " ")} in ${mcp[1]!.replaceAll("_", " ")}`
            : `Use ${tool || "a tool"}`;
  return { what: oneLine(what), question: false };
}

const ERRORS: Record<string, string> = {
  rate_limit: "Hit the usage limit",
  authentication_failed: "Needs you to sign in again",
  oauth_org_not_allowed: "Needs you to sign in again",
  billing_error: "There is a billing problem",
  account_on_hold: "Your account is on hold",
  server_error: "Claude's servers had a problem",
  max_output_tokens: "Its answer got too long",
};

/** Background work Claude waits for. A dev server left running is not: then it is your turn. */
const COMES_BACK = new Set(["subagent", "workflow", "teammate", "cloud session"]);

/** Turns one of Claude Code's events into ours, or null when the phone has no use for it. */
export function readHook(raw: unknown, at: number): HookMessage | null {
  const e = obj(raw);
  const session = str(e.session_id);
  if (!session) return null;
  const base = {
    session,
    name: oneLine(str(e.session_title)) || lastPart(str(e.cwd)) || "Claude Code",
    who: str(e.agent_id) || "main",
    at,
  };
  switch (e.hook_event_name) {
    case "UserPromptSubmit":
      return { ...base, event: "prompt" };
    case "PermissionRequest":
      return { ...base, event: "ask", ...describeAsk(str(e.tool_name), obj(e.tool_input)) };
    case "Elicitation":
      return { ...base, event: "ask", what: oneLine(str(e.message)) || "Has a question", question: true };
    case "Notification":
      return ["permission_prompt", "elicitation_dialog", "elicitation_url_dialog"].includes(str(e.notification_type))
        ? { ...base, event: "waiting" }
        : null;
    case "PostToolBatch":
    case "ElicitationResult":
      return { ...base, event: "answered" };
    case "Stop": {
      const tasks = Array.isArray(e.background_tasks) ? e.background_tasks.map(obj) : [];
      const waits = tasks.some((t) => t.status === "running" && COMES_BACK.has(str(t.type)));
      return { ...base, event: waits ? "paused" : "done" };
    }
    case "StopFailure":
      return { ...base, event: "stopped", what: ERRORS[str(e.error)] ?? "Ran into an error" };
    case "Interrupt":
      return { ...base, event: "interrupted" };
    case "SessionEnd":
      return { ...base, event: "end" };
    default:
      return null;
  }
}

async function main(): Promise<void> {
  // When Claude Code started this process, not when Node got round to it.
  const at = performance.timeOrigin;
  let text = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
  const message = readHook(JSON.parse(text), at);
  if (!message) return;
  const secrets = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "config", "secrets.json"), "utf8")) as { agentsToken?: string };
  await fetch(`http://127.0.0.1:${Number(process.argv[2]) || 8765}/agents`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...message, token: secrets.agentsToken }),
    signal: AbortSignal.timeout(1500),
  });
}

// Whatever goes wrong here is not Claude Code's problem.
if (import.meta.main) await main().catch(() => {});
