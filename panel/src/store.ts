// Latest state per topic on the phone, with per-topic subscriptions.

import type { StateMap, Topic } from "../../shared/protocol.ts";

type AnyListener = (data: unknown) => void;

export class Store {
  /** How far the phone's clock is ahead of the PC's, in ms. */
  ahead = 0;
  #data: Partial<StateMap> = {};
  #subs = new Map<Topic, Set<AnyListener>>();

  replace(state: Partial<StateMap>): void {
    const touched = new Set<Topic>([...(Object.keys(this.#data) as Topic[]), ...(Object.keys(state) as Topic[])]);
    this.#data = { ...state };
    for (const topic of touched) this.#notify(topic);
  }

  set<T extends Topic>(topic: T, data: StateMap[T]): void {
    this.#data[topic] = data;
    this.#notify(topic);
  }

  /** The time on the PC. */
  now(): number {
    return Date.now() - this.ahead;
  }

  get<T extends Topic>(topic: T): StateMap[T] | undefined {
    return this.#data[topic];
  }

  /** Calls `fn` now and on every change. Returns an unsubscribe function. */
  subscribe<T extends Topic>(topic: T, fn: (data: StateMap[T] | undefined) => void): () => void {
    let set = this.#subs.get(topic);
    if (!set) {
      set = new Set();
      this.#subs.set(topic, set);
    }
    const listener = fn as AnyListener;
    set.add(listener);
    fn(this.#data[topic]);
    return () => set.delete(listener);
  }

  /** Reads a dotted path such as "obs.streaming" or "audio.micMuted". */
  path(path: string): unknown {
    let value: unknown = this.#data;
    for (const key of path.split(".")) {
      if (value === null || typeof value !== "object") return undefined;
      value = (value as Record<string, unknown>)[key];
    }
    return value;
  }

  #notify(topic: Topic): void {
    const data = this.#data[topic];
    for (const fn of this.#subs.get(topic) ?? []) fn(data);
  }
}
