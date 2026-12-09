// A provider publishes one or more state topics. Providers run only while a phone is connected.

export interface Provider {
  readonly name: string;
  start(): void;
  stop(): void;
  /** One line for GET /health. */
  status(): string;
}

/** Runs `tick` every `ms`, never overlapping with itself. */
export class Poller {
  #timer: NodeJS.Timeout | null = null;
  #busy = false;
  readonly ms: number;
  readonly tick: () => Promise<void> | void;

  constructor(ms: number, tick: () => Promise<void> | void) {
    this.ms = ms;
    this.tick = tick;
  }

  start(): void {
    if (this.#timer) return;
    const run = async () => {
      if (this.#busy) return;
      this.#busy = true;
      try {
        await this.tick();
      } finally {
        this.#busy = false;
      }
    };
    void run();
    this.#timer = setInterval(run, this.ms);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  get running(): boolean {
    return this.#timer !== null;
  }
}
