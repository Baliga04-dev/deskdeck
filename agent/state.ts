// Latest value per topic. Emits only when a topic's value actually changes.

import type { StateMap, Topic } from "../shared/protocol.ts";

export type StateListener = <T extends Topic>(topic: T, data: StateMap[T]) => void;

export class StateStore {
  #values = new Map<Topic, { json: string; data: unknown }>();
  #listeners = new Set<StateListener>();

  set<T extends Topic>(topic: T, data: StateMap[T]): void {
    const json = JSON.stringify(data);
    if (this.#values.get(topic)?.json === json) return;
    this.#values.set(topic, { json, data });
    for (const listener of this.#listeners) listener(topic, data);
  }

  get<T extends Topic>(topic: T): StateMap[T] | undefined {
    return this.#values.get(topic)?.data as StateMap[T] | undefined;
  }

  snapshot(): Partial<StateMap> {
    const out: Partial<Record<Topic, unknown>> = {};
    for (const [topic, { data }] of this.#values) out[topic] = data;
    return out as Partial<StateMap>;
  }

  onChange(listener: StateListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
