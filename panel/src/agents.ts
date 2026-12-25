// What your coding agents want, in words: shared by the Agents page, its door and the key in the bar or on the rail.

import type { AgentSession, AgentsState } from "../../shared/protocol.ts";

/** Waits for you, whether or not now is the time to say so. */
export const wantsYou = (s: AgentSession) => s.state === "permission" || s.state === "question" || s.state === "stopped";

/** Those to call you for now. Nobody, while you are in a round or in focus. */
export function callers(state: AgentsState | null | undefined): AgentSession[] {
  return !state || state.quiet ? [] : state.sessions.filter((s) => wantsYou(s) && !s.seen);
}

/** Those kept back until you are out of it. */
export function held(state: AgentsState): AgentSession[] {
  return state.quiet ? state.sessions.filter((s) => wantsYou(s) && !s.seen) : [];
}

/** A folder name can be long, and what comes after it matters more. */
const short = (name: string) => (name.length > 16 ? `${name.slice(0, 15).trimEnd()}…` : name);

/** "deskdeck needs you", "2 need you". */
export function callText(sessions: AgentSession[]): string {
  return sessions.length === 1 ? `${short(sessions[0]!.name)} needs you` : `${sessions.length} need you`;
}

/** The one line on the door. */
export function agentsFact(state: AgentsState | null | undefined): { text: string; calls: boolean } {
  const calling = callers(state);
  if (calling.length) return { text: callText(calling), calls: true };
  const quiet = (text: string) => ({ text, calls: false });
  if (!state?.sessions.length) return quiet("No agents running");
  const waiting = held(state);
  if (waiting.length) return quiet(`${waiting.length} on hold`);
  const working = state.sessions.filter((s) => s.state === "working");
  if (working.length) return quiet(working.length === 1 ? `${short(working[0]!.name)} is working` : `${working.length} are working`);
  const first = state.sessions[0]!;
  return quiet(first.state === "done" ? `${short(first.name)} finished` : `${short(first.name)} is waiting`);
}

/** "just now", "3 min", "2 h 10 min". */
export function howLong(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min`;
  const rest = min % 60;
  return `${Math.floor(min / 60)} h${rest ? ` ${rest} min` : ""}`;
}
