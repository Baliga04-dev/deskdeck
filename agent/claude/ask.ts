// What Claude Code wants to do, in full, for the phone that may say yes to it; and that yes or no in Claude Code's words.
// The rule here: everything Claude Code would use is on the phone's screen, or the phone gets no keys for it.

import type { AgentAsk, AnswerMessage, AskPart, AskQuestion } from "../../shared/protocol.ts";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

/** Longer than this nobody reads on a phone. */
const MAX_TEXT = 12_000;

export type AskContent = Pick<AgentAsk, "parts" | "questions">;

/**
 * Characters you can't see, or that turn the text around them the other way, show as their number: a command must not
 * look like another one.
 */
export function plain(text: string): string {
  return text
    .replaceAll("\r\n", "\n")
    .replace(/[^\P{C}\n\t]|[\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]|[^\P{Zs} ]/gu, (c) => `⟨${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);
}

/** What comes first, and what we call it. Everything else a tool is given follows under its own name. */
const FIRST: Record<string, [key: string, label: string, kind?: AskPart["kind"]][]> = {
  Bash: [["command", "Command"]],
  PowerShell: [["command", "Command"]],
  Edit: [["file_path", "File"], ["old_string", "Takes out", "out"], ["new_string", "Puts in", "in"]],
  Write: [["file_path", "File"], ["content", "Becomes", "in"]],
  NotebookEdit: [["notebook_path", "File"], ["new_source", "Puts in", "in"]],
  WebFetch: [["url", "Address"]],
};
const LABELS: Record<string, string> = { description: "Claude says" };

function readQuestions(input: Obj): AskQuestion[] | null {
  if (!Array.isArray(input.questions) || !input.questions.length) return null;
  const questions: AskQuestion[] = [];
  for (const q of input.questions as unknown[]) {
    if (!isObj(q) || typeof q.question !== "string" || !Array.isArray(q.options) || !q.options.length) return null;
    const options = (q.options as unknown[]).map((o) => (isObj(o) && typeof o.label === "string" ? { label: o.label, about: typeof o.description === "string" ? o.description : "" } : null));
    if (options.includes(null)) return null;
    questions.push({ text: q.question, options: options as AskQuestion["options"], several: q.multiSelect === true });
  }
  // The answers go back under the question's own words, so two alike can't be told apart.
  return new Set(questions.map((q) => q.text)).size === questions.length ? questions : null;
}

/** null when it is something to answer on the PC. */
export function readAsk(tool: string, input: unknown, folder: string): AskContent | null {
  if (!tool || !isObj(input)) return null;
  // Saying yes to a plan also chooses how freely Claude works from there; that belongs on the big screen.
  if (tool === "ExitPlanMode") return null;
  if (JSON.stringify(input).length > MAX_TEXT) return null;
  if (tool === "AskUserQuestion") {
    const questions = readQuestions(input);
    return questions && { parts: [], questions };
  }
  const first = (FIRST[tool] ?? []).filter(([key]) => typeof input[key] === "string");
  const known = new Set(first.map(([key]) => key));
  const parts: AskPart[] = [
    ...first.map(([key, label, kind]) => ({ label, text: plain(input[key] as string), ...(kind ? { kind } : {}) })),
    ...Object.entries(input).filter(([key]) => !known.has(key)).map(([key, v]) => ({ label: LABELS[key] ?? plain(key), text: plain(typeof v === "string" ? v : JSON.stringify(v, null, 1)) })),
    ...(folder ? [{ label: "In", text: plain(folder) }] : []),
  ];
  // A command or a file says itself what it is. For anything else the tool's name matters most.
  return { parts: first.length ? parts : [{ label: "Tool", text: plain(tool) }, ...parts], questions: [] };
}

const NO = "The user said no to this from their phone, without giving a reason. Don't try to get the same thing done in another way. Go on without it, or ask them.";

/** What the hook prints for Claude Code. Throws when the answer doesn't fit what was asked. */
export function answerFor(input: unknown, ask: AskContent, answer: Pick<AnswerMessage, "yes" | "picks">): string {
  const say = (decision: Obj) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
  if (!answer.yes) return say({ behavior: "deny", message: NO });
  if (!ask.questions.length) return say({ behavior: "allow" });
  const answers = ask.questions.map((q, i) => {
    const picked = answer.picks?.[i] ?? [];
    const fits = picked.length > 0 && (q.several || picked.length === 1) && new Set(picked).size === picked.length && picked.every((n) => q.options[n]);
    if (!fits) throw new Error("Pick an answer to every question first");
    return [q.text, picked.map((n) => q.options[n]!.label).join(", ")];
  });
  return say({ behavior: "allow", updatedInput: { ...(input as Obj), answers: Object.fromEntries(answers) } });
}
