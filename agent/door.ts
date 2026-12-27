// The https door: the same deck as the plain one, one port further, encrypted with certificates this PC makes itself
// (certificate.ts). It is there once you have set it up on /pair, and it is the only way in for the phone that may answer
// Claude Code: over plain http anyone on the Wi-Fi could read along, or change the page and press Allow themselves.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:https";
import { isPrivate, newAuthority, readAuthority, serverCertificate, type Authority } from "./certificate.ts";
import { createLogger, errorMessage } from "./log.ts";

const log = createLogger("https");
const LOOK_MS = 30_000;
const RENEW_MS = 24 * 3600_000;

export interface DoorOptions {
  /** config/tls.json */
  path: string;
  port: number;
  host: string;
  /** The PC's name, which the certificate carries in the phone's settings. */
  pc: string;
  /** The PC's addresses right now, best first. */
  addresses: () => string[];
  serve: (tls: { key: string; cert: string }) => Server;
}

export class SecureDoor {
  #o: DoorOptions;
  #authority: Authority | null = null;
  #server: Server | null = null;
  #timer: NodeJS.Timeout | null = null;
  #shown = { addresses: "", at: 0 };
  #problem: string | null = null;

  constructor(opts: DoorOptions) {
    this.#o = opts;
  }

  /** null until it has been set up. */
  get authority(): Authority | null {
    return this.#authority;
  }

  /** What stands in the way of using it, in words for /pair. */
  get problem(): string | null {
    return this.#problem ?? (this.#authority && !this.address ? "This PC has no address on a home network right now" : null);
  }

  /** Where the phone should go, like "192.168.0.50:8766". */
  get address(): string | null {
    const [best] = this.#addresses();
    return best ? `${best}:${this.#o.port}` : null;
  }

  /** Opens it if it was ever set up. */
  open(): void {
    const { path } = this.#o;
    if (!existsSync(path)) return;
    try {
      this.#authority = readAuthority(JSON.parse(readFileSync(path, "utf8")));
    } catch {
      this.#authority = null;
    }
    if (this.#authority) this.#listen();
    else log.warn(`${path} is no longer usable: set up answering from the phone again on /pair`);
  }

  /** Makes the certificates, once. A phone that has the old ones needs the new ones then. */
  setUp(): void {
    if (!this.#authority) {
      const authority = newAuthority(this.#o.pc);
      writeFileSync(this.#o.path, JSON.stringify(authority, null, 2) + "\n", { mode: 0o600 });
      this.#authority = authority;
    }
    if (!this.#server) this.#listen();
  }

  close(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#server?.close();
    this.#server = this.#timer = null;
  }

  #addresses(): string[] {
    return this.#o.addresses().filter(isPrivate);
  }

  #listen(): void {
    const server = this.#o.serve(this.#certificate());
    server.on("error", (err: NodeJS.ErrnoException) => {
      this.#problem = err.code === "EADDRINUSE" ? `Another program is using port ${this.#o.port}, which this needs` : errorMessage(err);
      log.error(`no https on port ${this.#o.port}: ${this.#problem}`);
      this.close();
    });
    server.listen(this.#o.port, this.#o.host, () => {
      this.#problem = null;
      log.info(`https is open on port ${this.#o.port}`);
    });
    this.#server = server;
    this.#timer = setInterval(() => this.#keepUp(), LOOK_MS);
    this.#timer.unref();
  }

  /** The PC got another address, or the certificate is a day old. Open connections stay as they are. */
  #keepUp(): void {
    if (this.#addresses().join() === this.#shown.addresses && Date.now() - this.#shown.at < RENEW_MS) return;
    this.#server?.setSecureContext(this.#certificate());
    log.info(`new https certificate for ${this.#shown.addresses || "no address"}`);
  }

  #certificate(): { key: string; cert: string } {
    const addresses = this.#addresses();
    this.#shown = { addresses: addresses.join(), at: Date.now() };
    return serverCertificate(this.#authority!, addresses);
  }
}
