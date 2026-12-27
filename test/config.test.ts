import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DECK_PATH, loadDeck, loadSecrets, saveSecrets, parseDeckText, stripJsonc, validateDeck } from "../agent/config.ts";

const page = (widgets: unknown[], extra: Record<string, unknown> = {}) => ({ id: "p", title: "P", columns: 4, rows: 2, widgets, ...extra });

describe("stripJsonc", () => {
  it("removes comments and trailing commas but leaves strings alone", () => {
    const text = `{
      // a comment
      "url": "https://example.com//not-a-comment", /* block
      comment */ "list": [1, 2,],
      "quote": "say \\"hi\\" // still text",
    }`;
    const parsed = JSON.parse(stripJsonc(text));
    assert.deepEqual(parsed, { url: "https://example.com//not-a-comment", list: [1, 2], quote: 'say "hi" // still text' });
  });

  it("keeps line numbers so JSON errors point at the right line", () => {
    const text = '{\n/* one\ntwo */\n"a": 1\n}';
    assert.equal(stripJsonc(text).split("\n").length, text.split("\n").length);
  });
});

describe("validateDeck", () => {
  it("accepts the shipped deck.jsonc", () => {
    const result = loadDeck(DECK_PATH);
    assert.deepEqual(result.errors, []);
    assert.ok(result.deck);
    assert.deepEqual(result.deck.pages.map((p) => p.id), [
      "home", "stream", "chat", "camera", "stream-sound", "titles", "pc", "pc-sound", "power", "agents", "apps",
    ]);
  });

  it("fills in defaults", () => {
    const { deck, errors } = validateDeck({ pages: [page([{ type: "clock", x: 1, y: 1 }])] }, "win32");
    assert.deepEqual(errors, []);
    assert.equal(deck?.server.port, 8765);
    assert.deepEqual(deck?.system.disks, ["C:\\"]);
    assert.equal(deck?.panel.pixelShift, true);
    assert.deepEqual(deck?.power, { graceSeconds: 10, keepAwake: true });
    assert.deepEqual(deck?.server.addresses, []);
  });

  it("checks the power settings and actions", () => {
    const { errors } = validateDeck({
      power: { graceSeconds: 600 },
      actions: {
        nap: { type: "power", command: "sleep" },
        nuke: { type: "power", command: "format" },
      },
      pages: [page([{ type: "power", x: 1, y: 1, w: 2 }])],
    });
    const text = errors.join("\n");
    assert.match(text, /power\.graceSeconds: must be a whole number from 0 to 120/);
    assert.match(text, /actions\.nuke\.command: must be one of/);
    assert.doesNotMatch(text, /nap|widgets/);
  });

  it("takes fixed addresses only from home network ranges", () => {
    const check = (addresses: unknown) => validateDeck({ server: { addresses }, pages: [page([])] });
    assert.deepEqual(check(["192.168.0.50", "10.0.0.7"]).deck?.server.addresses, ["192.168.0.50", "10.0.0.7"]);
    for (const bad of ["192.168.0.50", ["8.8.8.8"], ["192.168.0.999"], ['192.168.0.5" & calc'], Array(5).fill("10.0.0.1")]) {
      assert.match(check(bad).errors.join(), /server\.addresses: must be a list of up to 4 home addresses/);
    }
  });

  it("explains bad actions with their path", () => {
    const { errors } = validateDeck({
      actions: {
        good: { type: "url", url: "https://x.y" },
        nourl: { type: "url", url: "example.com" },
        badkeys: { type: "keys", combo: "ctrl+banana" },
        "has.dot": { type: "url", url: "https://x.y" },
        what: { type: "shell", command: "rm -rf /" },
        loop: { type: "sequence", steps: ["loop"] },
        missing: { type: "sequence", steps: ["nope"] },
      },
      pages: [page([])],
    });
    const text = errors.join("\n");
    assert.match(text, /actions\.nourl\.url: needs a scheme/);
    assert.match(text, /actions\.badkeys\.combo: unknown key "banana"/);
    assert.match(text, /actions\.has\.dot: names use letters/);
    assert.match(text, /actions\.what\.type: must be one of/);
    assert.match(text, /actions\.loop\.steps\[0\]: a sequence cannot run itself/);
    assert.match(text, /actions\.missing\.steps\[0\]: no action named "nope"/);
    assert.doesNotMatch(text, /actions\.good/);
  });

  it("checks widgets: grid bounds, overlaps, action references", () => {
    const { errors } = validateDeck({
      actions: { yt: { type: "url", url: "https://youtube.com" } },
      pages: [
        page([
          { type: "clock", x: 1, y: 1, w: 2 },
          { type: "cpu", x: 2, y: 1 },
          { type: "ram", x: 4, y: 1, w: 2 },
          { type: "button", x: 1, y: 2, action: "nope" },
          { type: "button", x: 2, y: 2, action: "yt" },
          { type: "button", x: 3, y: 2, action: "obs.setScene" },
          { type: "rocket", x: 4, y: 2 },
        ]),
      ],
    });
    const text = errors.join("\n");
    assert.match(text, /pages\[0\]\.widgets\[1\]: overlaps widgets\[0\]/);
    assert.match(text, /widgets\[2\].*(must be a whole number from 1 to 4|sticks out)/);
    assert.match(text, /widgets\[3\]\.action: no action named "nope"/);
    assert.match(text, /widgets\[5\]\.action: needs a "scene"/);
    assert.match(text, /widgets\[6\]\.type: must be one of/);
    assert.doesNotMatch(text, /widgets\[4\]/);
  });

  it("checks doors point at a real page other than their own, and reads groups", () => {
    const { deck, errors } = validateDeck({
      pages: [
        page([
          { type: "door", x: 1, y: 1, page: "stream", fact: "stream" },
          { type: "door", x: 2, y: 1, page: "nowhere" },
          { type: "door", x: 3, y: 1, page: "p" },
          { type: "door", x: 4, y: 1, page: "stream", fact: "weather" },
        ]),
        { id: "stream", title: "On air", group: "stream", columns: 1, rows: 1, widgets: [] },
      ],
    });
    const text = errors.join("\n");
    assert.match(text, /pages\[0\]\.widgets\[1\]\.page: no page with the id "nowhere"/);
    assert.match(text, /pages\[0\]\.widgets\[2\]\.page: a door can't open its own page/);
    assert.match(text, /pages\[0\]\.widgets\[3\]\.fact: must be one of: stream, pc, agents/);
    assert.doesNotMatch(text, /widgets\[0\]/);
    assert.equal(deck, null);
    const ok = validateDeck({ pages: [page([]), { id: "s", title: "S", group: "stream", columns: 1, rows: 1, widgets: [] }] });
    assert.equal(ok.deck?.pages[1]?.group, "stream");
  });

  it("checks the rail like doors, and allows it on the first page only", () => {
    const stream = { id: "stream", title: "On air", columns: 1, rows: 1, widgets: [] };
    const home = (rail: unknown) => ({ ...page([{ type: "now", x: 1, y: 1 }]), rail });
    const ok = validateDeck({ pages: [home([{ page: "stream", label: "Stream", icon: "broadcast", fact: "stream" }]), stream] });
    assert.deepEqual(ok.errors, []);
    assert.deepEqual(ok.deck?.pages[0]?.rail, [{ page: "stream", label: "Stream", icon: "broadcast", fact: "stream" }]);
    assert.equal(ok.deck?.pages[1]?.rail, undefined);

    const { errors } = validateDeck({ pages: [home([{ page: "nowhere" }, { page: "p" }, { page: "stream", fact: "weather" }]), { ...stream, rail: [{ page: "p" }] }] });
    const text = errors.join("\n");
    assert.match(text, /pages\[0\]\.rail\[0\]\.page: no page with the id "nowhere"/);
    assert.match(text, /pages\[0\]\.rail\[1\]\.page: a door can't open its own page/);
    assert.match(text, /pages\[0\]\.rail\[2\]\.fact: must be one of: stream, pc, agents/);
    assert.match(text, /pages\[1\]\.rail: only the first page/);
    for (const bad of [[], "stream", Array(7).fill({ page: "stream" })]) {
      assert.match(validateDeck({ pages: [home(bad), stream] }).errors.join(), /pages\[0\]\.rail: must be a list of 1 to 6 doors/);
    }
  });

  it("fills in the show settings and checks them", () => {
    const { deck } = validateDeck({ pages: [page([])] });
    assert.deepEqual(deck?.show, { enabled: true, name: "", mic: "Mic/Aux", startMinutes: 5, camera: "" });
    const { errors } = validateDeck({ show: { startMinutes: 0 }, pages: [page([])] });
    assert.match(errors.join("\n"), /show\.startMinutes: must be a whole number from 1 to 60/);
  });

  it("checks show and stream-detail actions like the built-ins", () => {
    const { errors } = validateDeck({
      actions: {
        brb: { type: "show", command: "view", view: "brb" },
        party: { type: "show", command: "view", view: "party" },
        cam: { type: "show", command: "camera" },
        corner: { type: "show", command: "camera", spot: "rightLow", size: "s" },
        copy: { type: "kit", command: "copy", part: "twitchTags" },
        restream: { type: "url", url: "https://app.restream.io/home" },
      },
      pages: [
        page([
          { type: "stream-kit", x: 1, y: 1, w: 2, h: 2, links: [{ label: "Open Restream", action: "restream" }, { label: "Bad", action: "nope" }] },
          { type: "stream-kit", x: 3, y: 1, links: [1, 2, 3, 4] },
          { type: "show-keys", x: 4, y: 1 },
        ]),
      ],
    });
    const text = errors.join("\n");
    assert.match(text, /actions\.party: "view" must be one of: starting, game, clean, camera, brb, ending/);
    assert.match(text, /actions\.cam: needs "on", "spot" or "size"/);
    assert.match(text, /widgets\[0\]\.links\[1\]\.action: no action named "nope"/);
    assert.match(text, /widgets\[1\]\.links: must be a list of up to 3/);
    assert.doesNotMatch(text, /actions\.(brb|corner|copy|restream)|show-keys/);
  });

  it("rejects duplicate page ids and empty pages lists", () => {
    assert.match(validateDeck({ pages: [] }).errors.join(), /at least one page/);
    assert.match(validateDeck({ pages: [page([]), page([])] }).errors.join(), /used by another page/);
  });

  it("reports invalid JSON readably", () => {
    const { deck, errors } = parseDeckText("{ pages: ");
    assert.equal(deck, null);
    assert.match(errors[0]!, /not valid JSON/);
  });
});

describe("loadSecrets", () => {
  it("creates a strong token once and keeps it", () => {
    const dir = mkdtempSync(join(tmpdir(), "deskdeck-"));
    const path = join(dir, "secrets.json");
    const first = loadSecrets(path);
    assert.equal(first.created, true);
    assert.ok(first.secrets.token.length >= 43);
    const second = loadSecrets(path);
    assert.equal(second.created, false);
    assert.equal(second.secrets.token, first.secrets.token);
    assert.equal(second.secrets.agentsToken, first.secrets.agentsToken);
  });

  it("adds the keys an older file doesn't have, and keeps the rest", () => {
    const path = join(mkdtempSync(join(tmpdir(), "deskdeck-")), "secrets.json");
    const old = { token: "t".repeat(43), obsPassword: "mine", cs2Token: "c".repeat(43) };
    writeFileSync(path, JSON.stringify(old));
    const { secrets, created } = loadSecrets(path);
    assert.equal(created, false, "the phone stays paired");
    assert.deepEqual(secrets, { ...old, agentsToken: secrets.agentsToken, answerKey: secrets.answerKey, approver: null });
    assert.ok(secrets.agentsToken.length >= 43);
    assert.ok(secrets.answerKey.length >= 43);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), secrets);
  });

  it("keeps the phone that may answer Claude Code, if it is one", () => {
    const path = join(mkdtempSync(join(tmpdir(), "deskdeck-")), "secrets.json");
    const { secrets } = loadSecrets(path);
    const approver = { hash: "a".repeat(64), name: "Samsung SM-G981B" };
    saveSecrets({ ...secrets, approver }, path);
    assert.deepEqual(loadSecrets(path).secrets.approver, approver);
    saveSecrets({ ...secrets, approver: { hash: "", name: "anyone" } }, path);
    assert.equal(loadSecrets(path).secrets.approver, null);
  });

  it("never writes the OBS password from the environment to disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "deskdeck-"));
    const path = join(dir, "secrets.json");
    writeFileSync(path, JSON.stringify({ obsPassword: "from-file" }));
    process.env.DESKDECK_OBS_PASSWORD = "from-env";
    try {
      const { secrets } = loadSecrets(path);
      assert.equal(secrets.obsPassword, "from-env");
      saveSecrets(secrets, path); // what "Unpair all phones" does
      assert.equal(JSON.parse(readFileSync(path, "utf8")).obsPassword, "from-file");
    } finally {
      delete process.env.DESKDECK_OBS_PASSWORD;
    }
  });
});
