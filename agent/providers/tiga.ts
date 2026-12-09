// Keeps the "tiga" topic: whether Tiga answers, whether it is paused, due reminders, and the
// conversation from the phone. A command returns at once; Tiga's answer arrives as state, so a slow
// model never trips the phone's action timeout and every phone sees the same conversation.

import type { ActionDef } from "../../shared/deck.ts";
import type { TigaAction, TigaMessage, TigaState } from "../../shared/protocol.ts";
import { createLogger, errorMessage } from "../log.ts";
import type { StateStore } from "../state.ts";
import type { TigaBackend, TigaReplyAction, TigaTurn } from "../tiga/client.ts";
import { Poller, type Provider } from "./provider.ts";

const log = createLogger("tiga");

export const MAX_MESSAGES = 30;
const MAX_TEXT = 3000;
const HISTORY_TURNS = 8;

export type TigaActionDef = Extract<ActionDef, { type: "tiga" }>;

export interface TigaControl {
  run(def: TigaActionDef): Promise<void>;
}

export const OFFLINE_TIGA: TigaState = { connected: false, error: null, paused: false, busy: false, messages: [], reminders: [] };

function clip(text: string): string {
  return text.length > MAX_TEXT ? text.slice(0, MAX_TEXT - 1) + "…" : text;
}

function toAction(a: TigaReplyAction): TigaAction {
  return { tool: a.tool, ok: a.ok, status: a.status, pendingId: a.pending_id, summary: a.summary, error: a.error, outcome: "" };
}

export interface TigaProviderOptions {
  pollMs?: number;
  now?: () => number;
}

export class TigaProvider implements Provider, TigaControl {
  readonly name = "tiga";
  #store: StateStore;
  #backend: TigaBackend;
  #poller: Poller;
  #now: () => number;
  #state: TigaState = OFFLINE_TIGA;
  #nextId = 1;
  #lastLog = "";

  constructor(store: StateStore, backend: TigaBackend, opts: TigaProviderOptions = {}) {
    this.#store = store;
    this.#backend = backend;
    this.#now = opts.now ?? Date.now;
    this.#poller = new Poller(opts.pollMs ?? 5000, () => this.refresh());
    this.#store.set("tiga", this.#state);
  }

  start(): void {
    this.#poller.start();
  }

  stop(): void {
    this.#poller.stop();
  }

  status(): string {
    if (!this.#poller.running) return "stopped";
    return this.#state.connected ? (this.#state.paused ? "connected, paused" : "connected") : `waiting: ${this.#state.error ?? "connecting"}`;
  }

  async run(def: TigaActionDef): Promise<void> {
    switch (def.command) {
      case "ask":
        return this.#ask(def.text ?? "");
      case "pause":
        return this.#ask("Tiga stop");
      case "resume":
        return this.#ask("resume");
      case "clear":
        this.#patch({ messages: [] });
        return;
      case "confirm":
      case "cancel":
        return this.#decide(def.id ?? "", def.command);
      case "reminderDone":
        return this.#reminderDone(Number(def.id));
    }
  }

  /** Asks Tiga whether it is there, paused, and what is due. Also runs every few seconds. */
  async refresh(): Promise<void> {
    try {
      const s = await this.#backend.state();
      this.#patch({ connected: true, error: null, paused: s.paused, reminders: s.reminders });
      this.#logOnce("connected");
    } catch (err) {
      const message = errorMessage(err);
      this.#patch({ connected: false, error: message, reminders: [] });
      this.#logOnce(message);
    }
  }

  async #ask(text: string): Promise<void> {
    const said = text.trim();
    if (!said) throw new Error("Type something for Tiga to do");
    if (this.#state.busy) throw new Error("Tiga is still answering the last one");
    if (!this.#state.connected) {
      await this.refresh();
      if (!this.#state.connected) throw new Error(this.#state.error ?? "Tiga isn't reachable");
    }
    const history = this.#history();
    this.#add({ from: "you", text: said, actions: [] });
    this.#patch({ busy: true });
    void this.#send(said, history);
  }

  async #send(text: string, history: TigaTurn[]): Promise<void> {
    try {
      const reply = await this.#backend.command(text, history);
      this.#add({ from: "tiga", text: reply.reply || "Done.", actions: reply.actions.map(toAction) });
    } catch (err) {
      this.#add({ from: "tiga", text: errorMessage(err), actions: [], failed: true });
    } finally {
      this.#patch({ busy: false });
      void this.refresh(); // the answer may have paused Tiga or added a reminder
    }
  }

  async #decide(pendingId: string, how: "confirm" | "cancel"): Promise<void> {
    const action = this.#state.messages.flatMap((m) => m.actions).find((a) => a.pendingId === pendingId);
    if (!action) throw new Error("That request isn't on this panel any more");
    if (action.outcome === "working" || action.outcome === "confirmed" || action.outcome === "cancelled") return;
    this.#setOutcome(pendingId, "working", "");
    let problem: string | null;
    try {
      problem = await this.#backend.decide(pendingId, how);
    } catch (err) {
      problem = errorMessage(err);
    }
    this.#setOutcome(pendingId, problem ? "failed" : how === "confirm" ? "confirmed" : "cancelled", problem ?? "");
    if (problem) throw new Error(problem);
  }

  async #reminderDone(id: number): Promise<void> {
    if (!Number.isInteger(id) || id < 1) throw new Error("not a reminder id");
    await this.#backend.reminderDone(id);
    this.#patch({ reminders: this.#state.reminders.filter((r) => r.id !== id) });
  }

  /** The last few exchanges, in the shape Tiga's own phone page sends. */
  #history(): TigaTurn[] {
    return this.#state.messages
      .filter((m) => !m.failed)
      .slice(-HISTORY_TURNS)
      .map((m) => ({ role: m.from === "you" ? "user" : "assistant", content: m.text }));
  }

  #add(message: Omit<TigaMessage, "id" | "at">): void {
    const next: TigaMessage = { ...message, text: clip(message.text), id: this.#nextId++, at: this.#now() };
    this.#patch({ messages: [...this.#state.messages, next].slice(-MAX_MESSAGES) });
  }

  #setOutcome(pendingId: string, outcome: TigaAction["outcome"], error: string): void {
    this.#patch({
      messages: this.#state.messages.map((m) =>
        m.actions.some((a) => a.pendingId === pendingId)
          ? { ...m, actions: m.actions.map((a) => (a.pendingId === pendingId ? { ...a, outcome, error: error || a.error } : a)) }
          : m,
      ),
    });
  }

  #patch(change: Partial<TigaState>): void {
    this.#state = { ...this.#state, ...change };
    this.#store.set("tiga", this.#state);
  }

  #logOnce(line: string): void {
    if (line !== this.#lastLog) log.info(line);
    this.#lastLog = line;
  }
}
