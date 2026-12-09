// Talks to Tiga (the assistant in WSL) through its phone-remote API, the narrow API Tiga built for
// remote devices: commands go through Tiga's own brain, tiers and confirmations, exactly as from
// Tiga's phone page. See Tiga's docs/adr/0007.
//
//   GET  /api/phone/state                      paused, due reminders
//   POST /api/phone/command {text, history}    reply + actions
//   POST /api/phone/actions/{id}/confirm|cancel
//   POST /api/phone/reminders/{id}/done
//   GET  /api/settings/phone                   the pairing code (Tiga answers this only to its own PC)

export interface TigaReplyAction {
  tool: string;
  ok: boolean;
  status: string;
  pending_id: string;
  summary: string;
  error: string;
}

export interface TigaReply {
  reply: string;
  mode: string;
  actions: TigaReplyAction[];
}

export interface TigaPhoneState {
  paused: boolean;
  reminders: { id: number; text: string }[];
}

export interface TigaTurn {
  role: "user" | "assistant";
  content: string;
}

/** A failure the user can act on. `unpaired` means the pairing code was refused. */
export class TigaError extends Error {
  readonly unpaired: boolean;
  constructor(message: string, unpaired = false) {
    super(message);
    this.unpaired = unpaired;
  }
}

export const START_TIGA = "Tiga isn't running. Start it in WSL: cd ~/projects/TIGA && ./start_dev.sh";
export const PHONE_OFF = "Tiga's phone remote is off. Add TIGA_PHONE=on to tiga/.env and restart Tiga.";
export const NOT_PAIRED =
  "DeskDeck isn't paired with Tiga. Open Tiga's Settings → Phone remote, copy the code after #k= into config/secrets.json as tigaToken, and restart DeskDeck.";

export interface TigaClientOptions {
  url: () => string;
  fetch?: typeof fetch;
  /** Most calls are quick; a command can wait on Claude for a while. */
  timeoutMs?: number;
  commandTimeoutMs?: number;
}

type Json = Record<string, unknown>;

export class TigaClient {
  #opts: Required<TigaClientOptions>;

  constructor(opts: TigaClientOptions) {
    this.#opts = { fetch: globalThis.fetch, timeoutMs: 5000, commandTimeoutMs: 150_000, ...opts };
  }

  async state(token: string): Promise<TigaPhoneState> {
    const body = await this.#call("GET", "/api/phone/state", token);
    const reminders = Array.isArray(body.reminders) ? body.reminders : [];
    return {
      paused: body.paused === true,
      reminders: reminders
        .filter((r): r is { id: number; text: string } => typeof r?.id === "number" && typeof r?.text === "string")
        .map((r) => ({ id: r.id, text: r.text })),
    };
  }

  async command(token: string, text: string, history: TigaTurn[]): Promise<TigaReply> {
    const body = await this.#call("POST", "/api/phone/command", token, { text, history }, this.#opts.commandTimeoutMs);
    const actions = Array.isArray(body.actions) ? (body.actions as Json[]) : [];
    return {
      reply: typeof body.reply === "string" ? body.reply : "",
      mode: typeof body.mode === "string" ? body.mode : "",
      actions: actions.map((a) => ({
        tool: String(a.tool ?? ""),
        ok: a.ok === true,
        status: String(a.status ?? ""),
        pending_id: String(a.pending_id ?? ""),
        summary: String(a.summary ?? ""),
        error: String(a.error ?? ""),
      })),
    };
  }

  /** Confirms or cancels a waiting action. Resolves with Tiga's error text when it did not work. */
  async decide(token: string, pendingId: string, how: "confirm" | "cancel"): Promise<string | null> {
    const body = await this.#call("POST", `/api/phone/actions/${encodeURIComponent(pendingId)}/${how}`, token, {});
    if (body.ok === true) return null;
    return typeof body.error === "string" && body.error ? body.error : how === "cancel" ? "It was already done or gone" : "That didn't work";
  }

  async reminderDone(token: string, id: number): Promise<void> {
    await this.#call("POST", `/api/phone/reminders/${id}/done`, token, {});
  }

  /** Tiga's pairing code, which Tiga gives only to programs on its own PC. Null when it won't say. */
  async pairingCode(): Promise<string | null> {
    let body: Json;
    try {
      body = await this.#call("GET", "/api/settings/phone", "");
    } catch (err) {
      if (err instanceof TigaError && err.message === START_TIGA) throw err;
      return null; // 403: Tiga does not see DeskDeck as its own PC
    }
    if (body.enabled === false) throw new TigaError(PHONE_OFF);
    return typeof body.token === "string" && body.token ? body.token : null;
  }

  async #call(method: "GET" | "POST", path: string, token: string, body?: Json, timeoutMs = this.#opts.timeoutMs): Promise<Json> {
    let res: Response;
    try {
      res = await this.#opts.fetch(this.#opts.url() + path, {
        method,
        headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { "X-Tiga-Phone": token } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if ((err as Error).name === "TimeoutError") throw new TigaError("Tiga took too long to answer");
      throw new TigaError(START_TIGA);
    }
    let json: Json = {};
    try {
      json = (await res.json()) as Json;
    } catch {
      // an HTML error page or an empty body; the status code is enough
    }
    const detail = typeof json.detail === "string" ? json.detail : "";
    if (res.status === 401) throw new TigaError(NOT_PAIRED, true);
    if (res.status === 404 && /phone remote is off/i.test(detail)) throw new TigaError(PHONE_OFF);
    if (res.status === 422) throw new TigaError("Tiga could not read that request");
    if (!res.ok) throw new TigaError(detail || `Tiga answered ${res.status}`);
    if (json.ok === false && typeof json.error === "string" && json.error && !path.includes("/actions/")) {
      throw new TigaError(json.error);
    }
    return json;
  }
}

/** What the Tiga provider needs: the real Tiga (below) or pretend data (demo mode, tests). */
export interface TigaBackend {
  state(): Promise<TigaPhoneState>;
  command(text: string, history: TigaTurn[]): Promise<TigaReply>;
  decide(pendingId: string, how: "confirm" | "cancel"): Promise<string | null>;
  reminderDone(id: number): Promise<void>;
}

/**
 * The real Tiga, with the pairing code handled: the one in secrets.json if set, otherwise asked from
 * Tiga itself, and asked again once if Tiga refuses it (someone pressed "New pairing code").
 * A refused code means Tiga did nothing, so trying again cannot run a command twice.
 */
export class PairedTiga implements TigaBackend {
  #client: TigaClient;
  #configured: () => string;
  #learned = "";

  constructor(client: TigaClient, configuredToken: () => string) {
    this.#client = client;
    this.#configured = configuredToken;
  }

  state(): Promise<TigaPhoneState> {
    return this.#paired((t) => this.#client.state(t));
  }

  command(text: string, history: TigaTurn[]): Promise<TigaReply> {
    return this.#paired((t) => this.#client.command(t, text, history));
  }

  decide(pendingId: string, how: "confirm" | "cancel"): Promise<string | null> {
    return this.#paired((t) => this.#client.decide(t, pendingId, how));
  }

  reminderDone(id: number): Promise<void> {
    return this.#paired((t) => this.#client.reminderDone(t, id));
  }

  async #token(): Promise<string> {
    const configured = this.#configured();
    if (configured) return configured;
    if (!this.#learned) this.#learned = (await this.#client.pairingCode()) ?? "";
    if (!this.#learned) throw new TigaError(NOT_PAIRED, true);
    return this.#learned;
  }

  async #paired<T>(call: (token: string) => Promise<T>): Promise<T> {
    const token = await this.#token();
    try {
      return await call(token);
    } catch (err) {
      if (!(err instanceof TigaError) || !err.unpaired || this.#configured()) throw err;
      this.#learned = "";
      return call(await this.#token());
    }
  }
}
