// Which chat messages are worth coming back to after a round, and which of them come first when there is little room.

import type { ChatMessage } from "./protocol.ts";

/** 0 for ordinary talk, and for what you wrote yourself. */
export function worth(m: Pick<ChatMessage, "role" | "paid" | "mention" | "kind" | "first">): number {
  if (m.role === "owner") return 0;
  if (m.paid) return 4;
  if (m.mention) return 3;
  // Subs, raids, new members.
  if (m.kind === "event") return 2;
  return m.first ? 1 : 0;
}

/** The `n` that matter most, the newer ones when they matter as much, in the order they were said. */
export function pick(messages: ChatMessage[], n: number): ChatMessage[] {
  if (messages.length <= n) return messages;
  const best = messages.map((m, i) => ({ m, i })).sort((a, b) => worth(b.m) - worth(a.m) || b.i - a.i);
  return best
    .slice(0, n)
    .sort((a, b) => a.i - b.i)
    .map(({ m }) => m);
}
