// Which phone may answer Claude Code. That can let a command run on this PC, so being paired isn't enough: the phone has
// to come in through the https door (door.ts) and know a secret of its own, which it makes up and never sends anywhere
// else. There is one such phone at a time. The PC keeps a fingerprint, so nothing in its files can pose as the phone.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export interface ApproverRecord {
  /** SHA-256 of the phone's secret. */
  hash: string;
  /** What you know it by. */
  name: string;
}

/** Long enough to find the phone and scan it. */
const CODE_MS = 3 * 60_000;
/** 32 random bytes, as the panel makes them. */
const SECRET = /^[A-Za-z0-9_-]{43}$/;

const digest = (value: string) => createHash("sha256").update(value).digest();

export interface ApproverOptions {
  saved: ApproverRecord | null;
  /** Keeps the record. Called before the new phone is let in, or after the old one is out. */
  save: (record: ApproverRecord | null) => void;
  /** The phone that could answer until now no longer can: another took its place, or you took it away. */
  onGone: () => void;
  now?: () => number;
}

export class Approver {
  #o: ApproverOptions;
  #now: () => number;
  #record: ApproverRecord | null;
  #code: { value: string; until: number } | null = null;

  constructor(opts: ApproverOptions) {
    this.#o = opts;
    this.#now = opts.now ?? Date.now;
    this.#record = opts.saved;
  }

  /** What the phone that may answer is called, if there is one. */
  get phone(): string | null {
    return this.#record?.name ?? null;
  }

  /** The code that was handed out, while the phone hasn't used it yet. */
  get code(): string | null {
    return this.#code && this.#now() < this.#code.until ? this.#code.value : null;
  }

  /** Makes a code that lets one phone in, once, within a few minutes. The one before it stops working. */
  newCode(): void {
    this.#code = { value: randomBytes(32).toString("base64url"), until: this.#now() + CODE_MS };
  }

  /** Whether a phone may answer: by its secret, or by the code, which then makes this its secret. */
  admit(secret: string | undefined, code: string | undefined, name: string): boolean {
    if (!secret || !SECRET.test(secret)) return false;
    if (this.#record && timingSafeEqual(digest(secret), Buffer.from(this.#record.hash, "hex"))) return true;
    const open = this.code;
    if (!open || !code || !timingSafeEqual(digest(code), digest(open))) return false;
    this.#code = null;
    const record = { hash: digest(secret).toString("hex"), name };
    this.#o.save(record);
    this.#record = record;
    this.#o.onGone();
    return true;
  }

  /** From now on nobody can answer from a phone. */
  remove(): void {
    this.#code = null;
    if (!this.#record) return;
    this.#record = null;
    this.#o.onGone();
    this.#o.save(null);
  }
}

/** A record as read from a file, or null when it isn't one. */
export function readApprover(raw: unknown): ApproverRecord | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { hash, name } = raw as Record<string, unknown>;
  return typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash) && typeof name === "string" ? { hash, name } : null;
}
