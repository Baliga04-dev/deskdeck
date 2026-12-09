// What a chat platform reader looks like to the chat provider.

import type { ChatMessage, ChatSource } from "../../shared/protocol.ts";

export interface ChatSink {
  message(message: ChatMessage): void;
  status(status: ChatSource["status"], detail: string | null): void;
}

export interface ChatFeed {
  start(): void;
  stop(): void;
}
