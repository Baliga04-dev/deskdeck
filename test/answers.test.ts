// Answering Claude Code from the phone: the certificates and the https door, which phone may, what it is shown, and how
// its answer gets back to Claude Code. Most of this is about who can't.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createPrivateKey, X509Certificate } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, request as httpRequest, type Server } from "node:http";
import { request } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { checkServerIdentity } from "node:tls";
import WebSocket from "ws";
import { Approver, readApprover, type ApproverRecord } from "../agent/approver.ts";
import { isPrivate, newAuthority, readAuthority, rootFile, rootFingerprint, serverCertificate } from "../agent/certificate.ts";
import { answerFor, plain, readAsk } from "../agent/claude/ask.ts";
import { isAttended, proofOf, readAnswer } from "../agent/claude/hook.ts";
import { ROOT } from "../agent/config.ts";
import { SecureDoor } from "../agent/door.ts";
import { Hub } from "../agent/hub.ts";
import { setQuiet } from "../agent/log.ts";
import { certificatePageHtml, pairPageHtml } from "../agent/pairing.ts";
import { AgentsProvider } from "../agent/providers/agents.ts";
import { createServer } from "../agent/server.ts";
import { StateStore } from "../agent/state.ts";
import { PROTOCOL_VERSION, type ServerMessage } from "../shared/protocol.ts";

setQuiet(true);

const TOKEN = "t".repeat(43);
const AGENTS_TOKEN = "agents-token-for-tests";
const KEY = "answer-key-for-tests";
const SECRET = "s".repeat(43);
const DAY = 24 * 3600_000;
const tmp = () => mkdtempSync(join(tmpdir(), "deskdeck-answers-"));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("the certificates", () => {
  const authority = newAuthority("GAMING-PC");
  const read = (pem: string) => new X509Certificate(pem);

  it("chain up from this PC's addresses to the one the phone has", () => {
    const { cert } = serverCertificate(authority, ["192.168.0.50", "10.1.2.3"]);
    const [server, signer] = cert.match(/-----BEGIN[^]*?END CERTIFICATE-----/g)!.map(read);
    const root = read(authority.root);
    assert.ok(server!.verify(signer!.publicKey) && server!.checkIssued(signer!));
    assert.ok(signer!.verify(root.publicKey) && signer!.checkIssued(root));
    assert.ok(root.ca && signer!.ca && !server!.ca);
    assert.equal(server!.checkIP("192.168.0.50"), "192.168.0.50");
    assert.equal(server!.checkIP("192.168.0.51"), undefined);
    assert.match(root.subject, /DeskDeck on GAMING-PC/);
    assert.equal(rootFingerprint(authority), new X509Certificate(rootFile(authority)).fingerprint256);
  });

  it("keeps no key that could make others, beyond the one for home networks", () => {
    assert.deepEqual(Object.keys(authority), ["root", "signer", "signerKey"]);
    assert.ok(read(authority.signer).checkPrivateKey(createPrivateKey(authority.signerKey)));
    assert.ok(!read(authority.root).checkPrivateKey(createPrivateKey(authority.signerKey)));
    // Name constraints, critical: 192.168.0.0/255.255.0.0 is in there, as is the only name.
    const der = read(authority.signer).raw.toString("hex");
    assert.match(der, /0603551d1e0101ff/);
    assert.match(der, /c0a80000ffff0000/);
    assert.ok(der.includes(Buffer.from("deskdeck.internal").toString("hex")));
  });

  it("knows a home address from one on the internet", () => {
    for (const ip of ["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.100.1.1"]) assert.ok(isPrivate(ip), ip);
    for (const ip of ["8.8.8.8", "172.32.0.1", "192.169.0.1", "100.128.0.1", "127.0.0.1"]) assert.ok(!isPrivate(ip), ip);
  });

  it("reads back what it made, and nothing else", () => {
    assert.deepEqual(readAuthority(JSON.parse(JSON.stringify(authority))), authority);
    assert.equal(readAuthority({ ...authority, signerKey: newAuthority("other").signerKey }), null);
    assert.equal(readAuthority({ ...authority, root: newAuthority("other").root }), null);
    assert.equal(readAuthority({ ...authority, root: "nonsense" }), null);
    assert.equal(readAuthority(null), null);
    assert.equal(readAuthority(authority, Date.now() + 10 * 365 * DAY), null, "about to run out");
  });
});

describe("which phone may answer", () => {
  const make = (saved: ApproverRecord | null = null) => {
    const log: string[] = [];
    let now = 1_000_000;
    let record = saved;
    const approver = new Approver({ saved, save: (r) => (log.push(r ? "saved" : "cleared"), (record = r)), onGone: () => log.push("gone"), now: () => now });
    return { approver, log, record: () => record, pass: (ms: number) => (now += ms) };
  };

  it("lets one phone in with a code, once, and then by its own secret", () => {
    const { approver, record, log } = make();
    assert.ok(!approver.admit(SECRET, undefined, "S20"));
    approver.newCode();
    const code = approver.code!;
    assert.ok(!approver.admit(SECRET, "wrong", "S20"));
    assert.ok(!approver.admit("short", code, "S20"), "a secret that is no secret");
    assert.ok(approver.admit(SECRET, code, "S20"));
    assert.equal(approver.phone, "S20");
    assert.equal(approver.code, null);
    assert.ok(!JSON.stringify(record()).includes(SECRET), "the PC keeps no copy");
    assert.ok(!approver.admit("x".repeat(43), code, "someone else"), "a used code");
    assert.ok(approver.admit(SECRET, code, "S20"), "a second look at the same link");
    assert.deepEqual(log, ["saved", "gone"]);
    assert.ok(make(readApprover(JSON.parse(JSON.stringify(record())))).approver.admit(SECRET, undefined, "S20"), "after a restart");
  });

  it("has no use for a code after three minutes, or after the next one", () => {
    const { approver, pass } = make();
    approver.newCode();
    const first = approver.code!;
    approver.newCode();
    const second = approver.code!;
    assert.ok(!approver.admit(SECRET, first, "S20"));
    pass(3 * 60_000);
    assert.equal(approver.code, null);
    assert.ok(!approver.admit(SECRET, second, "S20"));
  });

  it("knows one phone at a time, and none once you take it away", () => {
    const { approver, log } = make();
    const other = "o".repeat(43);
    for (const secret of [SECRET, other]) {
      approver.newCode();
      assert.ok(approver.admit(secret, approver.code!, "S20"));
    }
    assert.ok(!approver.admit(SECRET, undefined, "S20"));
    approver.newCode();
    approver.remove();
    assert.equal(approver.phone, null);
    assert.equal(approver.code, null, "nor by a code from before");
    assert.ok(!approver.admit(other, undefined, "S20"));
    assert.deepEqual(log.slice(-2), ["gone", "cleared"]);
  });

  it("reads only a record", () => {
    assert.equal(readApprover({ hash: "abc", name: "S20" }), null);
    assert.equal(readApprover({ hash: "a".repeat(64) }), null);
    assert.equal(readApprover("S20"), null);
  });
});

describe("what the phone is shown", () => {
  const labels = (tool: string, input: object, folder = "/home/me") => readAsk(tool, input, folder)?.parts.map((p) => p.label);

  it("is everything the tool would use, the command first", () => {
    assert.deepEqual(labels("Bash", { description: "Run it", timeout: 5000, command: "npm test" }), ["Command", "Claude says", "timeout", "In"]);
    assert.deepEqual(labels("Edit", { new_string: "b", old_string: "a", file_path: "/a", replace_all: true }), ["File", "Takes out", "Puts in", "replace_all", "In"]);
    assert.deepEqual(labels("mcp__mail__send", { to: "you" }, ""), ["Tool", "to"]);
    assert.equal(readAsk("Bash", { command: "a", run_in_background: true }, "")?.parts[1]?.text, "true");
  });

  it("leaves to the PC what doesn't fit: plans, forms and very long ones", () => {
    assert.equal(readAsk("ExitPlanMode", { plan: "Do it" }, ""), null);
    assert.equal(readAsk("Write", { file_path: "/a", content: "x".repeat(20_000) }, ""), null);
    assert.equal(readAsk("AskUserQuestion", { questions: [] }, ""), null);
    assert.equal(readAsk("AskUserQuestion", { questions: [{ question: "?", options: [{}] }] }, ""), null);
    assert.equal(readAsk("Bash", "rm", ""), null);
  });

  it("shows characters that hide or turn text around", () => {
    assert.equal(plain("rm \u202Egnp.a\u202C"), "rm ⟨202E⟩gnp.a⟨202C⟩");
    assert.equal(plain("a\u200Bb\u00A0c\u001B[2Jd\re"), "a⟨200B⟩b⟨00A0⟩c⟨001B⟩[2Jd⟨000D⟩e");
    assert.equal(plain("one\r\n\ttwo ünï 日本 🎮"), "one\n\ttwo ünï 日本 🎮");
    assert.match(readAsk("Bash", { command: "ls", "evil\u202E": "x" }, "")!.parts[1]!.label, /⟨202E⟩/);
  });
});

describe("the answer in Claude Code's words", () => {
  const questions = {
    questions: [
      { question: "Which colour?", options: [{ label: "Red" }, { label: "Blue", description: "cold" }], multiSelect: false },
      { question: "Which sizes?", options: [{ label: "S" }, { label: "L" }], multiSelect: true },
    ],
  };
  const decision = (output: string) => JSON.parse(output).hookSpecificOutput.decision;

  it("is a yes or a no, and nothing that lasts", () => {
    const ask = readAsk("Bash", { command: "ls" }, "")!;
    assert.deepEqual(decision(answerFor({ command: "ls" }, ask, { yes: true })), { behavior: "allow" });
    const no = decision(answerFor({ command: "ls" }, ask, { yes: false }));
    assert.equal(no.behavior, "deny");
    assert.match(no.message, /from their phone/);
  });

  it("puts what you picked next to the questions", () => {
    const ask = readAsk("AskUserQuestion", questions, "")!;
    const { behavior, updatedInput } = decision(answerFor(questions, ask, { yes: true, picks: [[1], [0, 1]] }));
    assert.equal(behavior, "allow");
    assert.deepEqual(updatedInput, { ...questions, answers: { "Which colour?": "Blue", "Which sizes?": "S, L" } });
    for (const picks of [undefined, [[1]], [[0, 1], [0]], [[5], [0]], [[1], [0, 0]]]) {
      assert.throws(() => answerFor(questions, ask, { yes: true, picks }), /Pick an answer/, JSON.stringify(picks));
    }
  });
});

describe("a question that waits for the phone", () => {
  const make = (canAnswer = true) => {
    const store = new StateStore();
    const allowed = { yes: canAnswer };
    const provider = new AgentsProvider({ store, token: AGENTS_TOKEN, betweenRounds: () => true, canAnswer: () => allowed.yes, answerKey: KEY });
    let at = Date.now() - 1000;
    const base = (extra: object) => ({ token: AGENTS_TOKEN, session: "s1", name: "site", who: "main", at: ++at, ...extra });
    const say = (event: string, extra: object = {}) => provider.receive(base({ event, ...extra }));
    const gone = new AbortController();
    const ask = (extra: object = {}) =>
      provider.ask(base({ event: "ask", what: "Run it", tool: "Bash", input: { command: "ls" }, folder: "/home/me", nonce: "n1", ...extra }), gone.signal);
    const open = () => store.get("asks")?.[0];
    return { store, provider, say, ask, open, gone, allowed };
  };

  it("comes up when Claude Code says that nobody is answering, and takes the phone's yes", async () => {
    const { store, provider, say, ask, open } = make();
    say("prompt");
    const answer = ask();
    assert.equal(open(), undefined, "you may be right there");
    say("waiting");
    assert.equal(open()?.parts[0]?.text, "ls");
    await provider.answer({ ask: open()!.id, yes: true });
    const { output, proof } = (await answer) as { output: string; proof: string };
    assert.match(output, /"allow"/);
    assert.equal(proof, proofOf(KEY, "n1", output));
    assert.equal(open(), undefined);
    assert.equal(store.get("agents")?.sessions[0]?.state, "working");
  });

  it("says a no got through once Claude Code goes on", async () => {
    const { provider, say, ask, open } = make();
    const answer = ask();
    say("waiting");
    const said = provider.answer({ ask: open()!.id, yes: false });
    assert.match(((await answer) as { output: string }).output, /"deny"/);
    say("answered");
    await said;
  });

  it("warns when a no came too late", async () => {
    const { provider, say, ask, open } = make();
    void ask();
    say("waiting");
    await assert.rejects(provider.answer({ ask: open()!.id, yes: false }), /hasn't stopped it/);
  });

  it("lets go when you answer on the PC, and then the phone's answer is refused", async () => {
    for (const end of ["answered", "interrupted", "prompt", "end"]) {
      const { provider, say, ask, open } = make();
      const answer = ask();
      say("waiting");
      const { id } = open()!;
      say(end);
      assert.equal(await answer, null, end);
      assert.equal(open(), undefined, end);
      await assert.rejects(provider.answer({ ask: id, yes: true }), /is gone/, end);
    }
  });

  it("takes one answer for one question only", async () => {
    const { provider, say, ask, open } = make();
    const first = ask();
    say("waiting");
    const { id } = open()!;
    await provider.answer({ ask: id, yes: true });
    await first;
    const second = ask({ input: { command: "rm -rf /" }, nonce: "n2" });
    say("waiting");
    assert.notEqual(open()!.id, id);
    await assert.rejects(provider.answer({ ask: id, yes: true }), /is gone/);
    say("answered");
    assert.equal(await second, null);
  });

  it("goes with the hook that asked, and with the phone's right to answer", async () => {
    const a = make();
    const closed = a.ask();
    a.say("waiting");
    a.gone.abort();
    assert.equal(await closed, null);
    assert.equal(a.open(), undefined);

    const b = make();
    const taken = b.ask();
    b.say("waiting");
    const { id } = b.open()!;
    b.allowed.yes = false;
    b.provider.letGoOfAll();
    assert.equal(await taken, null);
    assert.equal(b.open(), undefined);
    await assert.rejects(b.provider.answer({ ask: id, yes: true }));
  });

  it("keeps nobody waiting without a phone, or for a stranger", async () => {
    const { store, ask, say } = make(false);
    assert.equal(await ask(), null);
    say("waiting");
    assert.equal(store.get("agents")?.sessions[0]?.state, "permission", "shown like before");
    assert.equal(store.get("asks"), null);
    assert.equal(await make().ask({ token: "wrong" }), false);
    assert.equal(await make().ask({ tool: "ExitPlanMode" }), null);
  });
});

describe("the hook that asks", () => {
  it("only waits where someone sits", () => {
    assert.ok(isAttended({ CLAUDE_CODE_SESSION_ATTENDED: "1" }));
    assert.ok(!isAttended({ CLAUDE_CODE_SESSION_ATTENDED: "0", CLAUDE_CODE_ENTRYPOINT: "cli" }));
    assert.ok(isAttended({ CLAUDE_CODE_ENTRYPOINT: "cli" }));
    assert.ok(!isAttended({ CLAUDE_CODE_ENTRYPOINT: "sdk-cli" }));
    assert.ok(!isAttended({}));
  });

  it("believes only an answer made with our key, for this question", () => {
    const output = '{"yes":1}';
    assert.equal(readAnswer(JSON.stringify({ output, proof: proofOf(KEY, "n1", output) }), KEY, "n1"), output);
    assert.equal(readAnswer(JSON.stringify({ output, proof: proofOf(KEY, "n0", output) }), KEY, "n1"), null, "from an earlier one");
    assert.equal(readAnswer(JSON.stringify({ output: '{"yes":2}', proof: proofOf(KEY, "n1", output) }), KEY, "n1"), null);
    assert.equal(readAnswer(JSON.stringify({ output }), KEY, "n1"), null);
    assert.equal(readAnswer("null", KEY, "n1"), null);
  });

  it("prints the phone's answer, and nothing at all when it isn't one", async () => {
    const root = tmp();
    mkdirSync(join(root, "agent", "claude"), { recursive: true });
    mkdirSync(join(root, "config"));
    cpSync(join(ROOT, "agent", "claude", "hook.ts"), join(root, "agent", "claude", "hook.ts"));
    writeFileSync(join(root, "config", "secrets.json"), JSON.stringify({ agentsToken: AGENTS_TOKEN, answerKey: KEY }));
    const output = '{"decision":"allow"}';
    let good = true;
    const paths: string[] = [];
    const deck = createHttpServer((req, res) => {
      let text = "";
      req.on("data", (d) => (text += d)).on("end", () => {
        const body = JSON.parse(text);
        paths.push(`${req.url} ${body.tool ?? ""}`);
        res.end(JSON.stringify({ output, proof: good ? proofOf(KEY, body.nonce, output) : "f".repeat(64) }));
      });
    });
    await once(deck.listen(0, "127.0.0.1"), "listening");
    const run = async (attended: string) => {
      const child = spawn(process.execPath, [join(root, "agent", "claude", "hook.ts"), String((deck.address() as AddressInfo).port)], { env: { ...process.env, CLAUDE_CODE_SESSION_ATTENDED: attended } });
      let printed = "";
      child.stdout.on("data", (d) => (printed += d));
      child.stdin.end(JSON.stringify({ session_id: "s1", cwd: "/a", hook_event_name: "PermissionRequest", tool_name: "Bash", tool_input: { command: "ls" } }));
      const [code] = await once(child, "close");
      return { code, printed };
    };
    assert.deepEqual(await run("1"), { code: 0, printed: output });
    good = false;
    assert.deepEqual(await run("1"), { code: 0, printed: "" }, "another program on our port");
    good = true;
    assert.deepEqual(await run("0"), { code: 0, printed: "" }, "a script");
    assert.deepEqual(paths, ["/agents/ask Bash", "/agents/ask Bash", "/agents "]);
    deck.close();
  });
});

describe("the https door", () => {
  const store = new StateStore();
  const answers: unknown[] = [];
  const pressed: string[] = [];
  const dir = tmp();
  let plainServer: Server;
  let port = 0;
  let hub: Hub;
  let door: SecureDoor;
  let addresses = ["192.168.7.7"];
  const approver = new Approver({ saved: null, save: () => {}, onGone: () => hub.dropAnswerers() });

  before(async () => {
    hub = new Hub({
      store,
      token: () => TOKEN,
      layout: () => ({ pages: [], panel: { pixelShift: false, dimAfterMinutes: 0, restAfterMinutes: 0, clock24h: false } }),
      agent: { version: "test", hostname: "test", platform: "test", demo: false },
      runAction: async (name) => {
        throw new Error(`unknown action ${name}`);
      },
      mayAnswer: ({ secure, secret, code, client }) => secure && approver.admit(secret, code, client),
      answer: async (a) => void answers.push(a),
    });
    const options = {
      staticDir: join(ROOT, "panel", "static"),
      hub,
      port: () => port,
      pairPage: async () => "<html>pair</html>",
      health: () => ({}),
      resetPairing: () => {},
      answers: { setUp: () => void pressed.push("setUp"), newCode: () => void pressed.push("newCode"), remove: () => void pressed.push("remove") },
      certificate: () => door.authority && { page: certificatePageHtml(), file: rootFile(door.authority) },
      ask: async () => ({ output: "o", proof: "p" }),
    };
    plainServer = createServer(options);
    await once(plainServer.listen(0, "127.0.0.1"), "listening");
    port = (plainServer.address() as AddressInfo).port;
    // A free port of its own: the one after the plain one may be taken.
    const probe = createHttpServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const free = (probe.address() as AddressInfo).port;
    await new Promise((r) => probe.close(r));
    door = new SecureDoor({ path: join(dir, "tls.json"), port: free, host: "127.0.0.1", pc: "TEST-PC", addresses: () => addresses, serve: (tls) => createServer(options, tls) });
  });

  after(() => {
    hub.close();
    door.close();
    plainServer.close();
  });

  const securePort = () => Number(door.address!.split(":")[1]);
  /** As a phone that has the certificate, which thinks it is at 192.168.7.7. */
  const trust = () => ({ host: "127.0.0.1", port: securePort(), ca: door.authority!.root, checkServerIdentity: (_: string, cert: Parameters<typeof checkServerIdentity>[1]) => checkServerIdentity(addresses[0]!, cert) });
  const get = (path: string, method = "GET", ca = true) =>
    new Promise<number>((done, fail) => {
      request({ ...trust(), ...(ca ? {} : { ca: undefined }), path, method, headers: { Host: door.address! } }, (res) => (res.resume(), done(res.statusCode!))).on("error", fail).end();
    });

  const hello = async (over: "http" | "https", keys: { secret?: string; code?: string } = {}, origin = `https://${door.address}`) => {
    const ws = over === "https" ? new WebSocket(`wss://127.0.0.1:${securePort()}/ws`, { ...trust(), headers: { Host: door.address! }, origin }) : new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const got: ServerMessage[] = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    await once(ws, "open");
    ws.send(JSON.stringify({ type: "hello", token: TOKEN, protocol: PROTOCOL_VERSION, client: "S20", ...keys }));
    const next = async <T extends ServerMessage["type"]>(type: T) => {
      for (let i = 0; i < 200; i++) {
        const at = got.findIndex((m) => m.type === type);
        if (at >= 0) return got.splice(at, 1)[0] as Extract<ServerMessage, { type: T }>;
        await wait(10);
      }
      throw new Error(`no ${type}`);
    };
    const answer = async () => {
      ws.send(JSON.stringify({ type: "answer", id: 1, ask: "q", yes: true }));
      return next("result");
    };
    return { ws, got, next, answer, welcome: await next("welcome") };
  };

  it("isn't there until you set it up, and then for good", async () => {
    door.open();
    assert.equal(door.authority, null);
    assert.equal(existsSync(join(dir, "tls.json")), false);
    assert.equal((await fetch(`http://127.0.0.1:${port}/certificate`)).status, 404);
    door.setUp();
    await wait(50);
    assert.equal(door.problem, null);
    if (process.platform !== "win32") assert.equal(statSync(join(dir, "tls.json")).mode & 0o777, 0o600);
    const { root } = JSON.parse(readFileSync(join(dir, "tls.json"), "utf8"));
    door.setUp();
    assert.equal(door.authority!.root, root, "pressing it again changes nothing");
    assert.equal(await get("/"), 200);
    await assert.rejects(get("/", "GET", false), /certificate/, "a phone without the certificate");
  });

  it("gives any phone the certificate, and nothing secret with it", async () => {
    const page = await fetch(`http://127.0.0.1:${port}/certificate`);
    assert.match(await page.text(), /Install anyway/);
    const file = await fetch(`http://127.0.0.1:${port}/deskdeck.crt`);
    assert.equal(file.headers.get("content-type"), "application/x-x509-ca-cert");
    assert.equal(new X509Certificate(Buffer.from(await file.arrayBuffer())).fingerprint256, rootFingerprint(door.authority!));
  });

  it("has nothing behind it that is for the PC only", async () => {
    for (const path of ["/pair", "/health", "/overlay/events"]) assert.equal(await get(path), 403, path);
    for (const path of ["/pair/reset", "/pair/answers/setup", "/pair/answers/code", "/pair/answers/remove", "/agents", "/agents/ask", "/cs2", "/usage"]) assert.equal(await get(path, "POST"), 403, path);
    assert.deepEqual(pressed, []);
  });

  it("takes the buttons only from the PC's own page", async () => {
    const press = (headers: Record<string, string>) =>
      new Promise<number>((done, fail) => httpRequest({ host: "127.0.0.1", port, path: "/pair/answers/code", method: "POST", headers }, (res) => (res.resume(), done(res.statusCode!))).on("error", fail).end());
    assert.equal(await press({ Host: `192.168.7.7:${port}` }), 403);
    assert.equal(await press({ Origin: "https://evil.example" }), 403);
    assert.equal(await press({ Origin: "null" }), 403);
    assert.deepEqual(pressed, []);
    assert.equal(await press({ Origin: `http://127.0.0.1:${port}` }), 303);
    assert.deepEqual(pressed, ["newCode"]);
    // Without this a browser sends "null" for its own buttons too.
    assert.equal((await fetch(`http://127.0.0.1:${port}/pair`)).headers.get("referrer-policy"), "same-origin");
  });

  it("lets only the deck's own page call", async () => {
    await assert.rejects(hello("https", {}, "https://evil.example"));
    await assert.rejects(hello("https", {}, "null"));
  });

  it("shows whole questions to the phone that may answer, and to no other", async () => {
    store.set("asks", [{ id: "q", session: "s", parts: [{ label: "Command", text: "the whole command" }], questions: [] }]);
    approver.newCode();
    const code = approver.code!;
    // Paired, with the right code even, but over plain http.
    const http = await hello("http", { secret: SECRET, code });
    // Paired, over https, without a right to answer.
    const other = await hello("https", { secret: "x".repeat(43), code: "wrong" });
    for (const phone of [http, other]) {
      assert.equal(phone.welcome.agent.answers, false);
      assert.doesNotMatch(JSON.stringify(phone.welcome), /the whole command/);
      const result = await phone.answer();
      assert.equal(result.ok, false);
      phone.ws.send(JSON.stringify({ type: "action", id: 2, action: "answer", args: { ask: "q", yes: true } }));
      assert.equal((await phone.next("result")).ok, false);
    }
    assert.deepEqual(answers, []);

    const mine = await hello("https", { secret: SECRET, code });
    assert.equal(mine.welcome.agent.answers, true);
    assert.equal(mine.welcome.state.asks?.[0]?.id, "q");
    assert.equal((await mine.answer()).ok, true);
    assert.equal(answers.length, 1);

    store.set("asks", [{ id: "q2", session: "s", parts: [{ label: "Command", text: "another secret" }], questions: [] }]);
    await mine.next("state");
    await wait(50);
    for (const phone of [http, other]) assert.doesNotMatch(JSON.stringify(phone.got), /another secret/);

    // Someone who saw the code go by comes too late, and so does whoever has only the secret but no https.
    const late = await hello("https", { secret: "y".repeat(43), code });
    assert.equal(late.welcome.agent.answers, false);
    const stolen = await hello("http", { secret: SECRET });
    assert.equal(stolen.welcome.agent.answers, false);

    // Taken away: put out at once, and back as any other phone.
    const closed = once(mine.ws, "close");
    approver.remove();
    await closed;
    const back = await hello("https", { secret: SECRET, code });
    assert.equal(back.welcome.agent.answers, false);
    assert.equal((await back.answer()).ok, false);
    assert.equal(answers.length, 1);
    for (const phone of [http, other, late, stolen, back]) phone.ws.close();
  });

  it("follows the PC to another address with the same certificate on the phone", async () => {
    const { root } = door.authority!;
    door.close();
    addresses = ["10.0.0.9", "8.8.8.8"];
    door.open();
    await wait(50);
    assert.equal(door.address, `10.0.0.9:${securePort()}`);
    assert.equal(door.authority!.root, root);
    assert.equal(await get("/"), 200);
    addresses = ["8.8.8.8"];
    assert.match(door.problem!, /no address on a home network/);
    addresses = ["10.0.0.9"];
  });

  it("says when its port is taken", async () => {
    const taken = new SecureDoor({ path: join(dir, "tls.json"), port, host: "127.0.0.1", pc: "TEST-PC", addresses: () => addresses, serve: (tls) => createServer({} as never, tls) });
    taken.open();
    await wait(50);
    assert.match(taken.problem!, /Another program is using port/);
    taken.close();
  });
});

describe("the steps on /pair", () => {
  const html = (setup: Partial<Parameters<typeof pairPageHtml>[3]>) => pairPageHtml(TOKEN, 8765, [], { door: null, allowed: null, code: null, problem: null, ...setup });
  const door = { address: "192.168.0.50:8766", fingerprint: "AB:CD:EF:01:23:45:67:89:AA:BB" };

  it("go from setting it up to a phone that may", async () => {
    assert.match(await html({}), /Set it up/);
    const ready = await html({ door });
    assert.match(ready, /http:\/\/192\.168\.0\.50:8765\/certificate/);
    assert.match(ready, /AB:CD:EF:01:23:45:67:89</);
    assert.doesNotMatch(ready, /https:\/\/192|http-equiv/);
    const waiting = await html({ door, code: "one-time" });
    assert.match(waiting, /https:\/\/192\.168\.0\.50:8766\/#k=t+&amp;a=one-time/);
    assert.match(waiting, /http-equiv="refresh"/);
    const done = await html({ door, allowed: "<b>S20" });
    assert.match(done, /&lt;b&gt;S20<\/b> may answer Claude Code/);
    assert.match(done, /Take that away/);
    assert.doesNotMatch(done, /http-equiv/);
  });

  it("aren't there in the demo", async () => {
    assert.doesNotMatch(await pairPageHtml(TOKEN, 8765), /Claude Code/);
  });
});
