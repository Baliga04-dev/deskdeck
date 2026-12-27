// Pairing: which address the phone should use, the QR code, and the PC-only /pair page.

import os from "node:os";
import QRCode from "qrcode";
import { CERTIFICATE_FILE, CERTIFICATE_PATH } from "./server.ts";

export interface LanAddress {
  name: string;
  address: string;
  /** One of the addresses this PC always keeps (`server.addresses`). */
  fixed?: boolean;
}

const SKIP = /vethernet|wsl|hyper-v|virtualbox|vmware|docker|loopback|bluetooth|npcap/i;

function score(name: string, address: string): number {
  let s = 0;
  if (/wi-?fi|wlan|wireless/i.test(name)) s += 3;
  if (/ethernet|^eth|^en/i.test(name)) s += 2;
  if (/^192\.168\./.test(address)) s += 2;
  else if (/^10\./.test(address)) s += 1;
  if (/tailscale|zerotier/i.test(name)) s -= 1;
  return s;
}

/** IPv4 addresses a phone on the same network can reach: the fixed ones first, in their order, then the best guess. */
export function lanAddresses(fixed: readonly string[] = [], interfaces = os.networkInterfaces()): LanAddress[] {
  const out: (LanAddress & { score: number })[] = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs || SKIP.test(name)) continue;
    for (const a of addrs) {
      if (a.family !== "IPv4" || a.internal || a.address.startsWith("169.254.")) continue;
      const rank = fixed.indexOf(a.address);
      out.push({ name, address: a.address, score: rank >= 0 ? 100 - rank : score(name, a.address) });
    }
  }
  return out.sort((a, b) => b.score - a.score).map(({ name, address }) => (fixed.includes(address) ? { name, address, fixed: true } : { name, address }));
}

/** The address phones should use for good: the first of `server.addresses` this PC really has right now. */
export function fixedAddress(fixed: readonly string[], interfaces = os.networkInterfaces()): string | undefined {
  return lanAddresses(fixed, interfaces).find((a) => a.fixed)?.address;
}

/** The token goes in the URL fragment, which browsers never send to the server or log. */
export function pairUrl(host: string, port: number, token: string): string {
  return `http://${host}:${port}/#k=${encodeURIComponent(token)}`;
}

export async function terminalQr(text: string): Promise<string> {
  return QRCode.toString(text, { type: "terminal", small: true, errorCorrectionLevel: "L" });
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** How far along you are with letting a phone answer Claude Code. */
export interface AnswerSetup {
  /** The https door, once it is there: what the phone opens, and how to recognise its certificate. */
  door: { address: string; fingerprint: string } | null;
  /** The phone that may answer, by name. */
  allowed: string | null;
  /** Handed out just now, and not used yet. */
  code: string | null;
  problem: string | null;
}

const qr = (text: string) => QRCode.toString(text, { type: "svg", margin: 1, errorCorrectionLevel: "L" });
const button = (path: string, label: string) => `<form method="post" action="${path}"><button type="submit">${label}</button></form>`;

/** The part of the page about answering Claude Code. */
async function answerSetupHtml({ door, allowed, code, problem }: AnswerSetup, token: string, port: number): Promise<string> {
  const head = `<h2 class="part">Answer Claude Code from the phone</h2>${problem ? `<p class="warn">${escapeHtml(problem)}</p>` : ""}`;
  if (!door) {
    return `${head}<p>When Claude Code asks whether it may run something, one phone can say yes or no. That goes over your Wi-Fi, encrypted, so nobody else on it can read along or answer for you. It takes a few minutes, once.</p>${button("/pair/answers/setup", "Set it up")}`;
  }
  const host = door.address.slice(0, door.address.indexOf(":"));
  const certificate = `http://${host}:${port}${CERTIFICATE_PATH}`;
  const open = code && `https://${door.address}/#k=${encodeURIComponent(token)}&a=${code}`;
  const done = allowed && !code;
  const first = `<section>
      <h3>1. Put DeskDeck's certificate on the phone</h3>
      <p>Scan this and follow the steps there. Once is enough, also when this PC gets another address.</p>
      <div class="qr small">${await qr(certificate)}</div>
      <code>${escapeHtml(certificate)}</code>
      <p>To be sure nobody swapped it on the way: in the phone's settings, under <b>View security certificates</b> and then <b>User</b>, its SHA-256 fingerprint starts with <b class="print">${door.fingerprint.slice(0, 23)}</b></p>
    </section>`;
  const second = open
    ? `<section class="best">
      <h3>2. Scan this with the phone that may answer</h3>
      <p>It works once, for three minutes. If the phone warns that the connection isn't private, don't go on: the certificate isn't on it yet.</p>
      <div class="qr small">${await qr(open)}</div>
      <code>${escapeHtml(open)}</code>
    </section>`
    : `<section>
      <h3>2. Let the phone answer</h3>
      <p>This makes a code to scan with it. That phone will be able to say yes to commands Claude Code wants to run on this PC.</p>
      ${button("/pair/answers/code", "Let a phone answer")}
    </section>`;
  if (!done) return `${head}<div class="grid">${first}${second}</div>`;
  return `${head}<p><b>${escapeHtml(allowed)}</b> may answer Claude Code, at <b>https://${escapeHtml(door.address)}</b></p>
    ${button("/pair/answers/remove", "Take that away")}
    <details><summary>Another phone, or this PC got another address</summary><div class="grid">${first}${second}</div></details>`;
}

/** What a phone sees that comes for the certificate. */
export function certificatePageHtml(): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>DeskDeck's certificate</title>
<style>${PAGE_CSS}
  body { margin: 24px auto; } ol { padding-left: 22px; } li { margin-bottom: 14px; }
  a.button { display: block; text-align: center; text-decoration: none; margin: 20px 0; padding: 14px 16px; font-size: 17px; }
</style></head><body>
<h1>Put DeskDeck's certificate on this phone</h1>
<p>With it, this phone knows your PC for sure, and what they say to each other is encrypted. You do this once.</p>
<a class="button" href="${CERTIFICATE_FILE}" download="deskdeck.crt">Download the certificate</a>
<ol>
  <li>Tap the button. If Chrome asks whether to keep the file, tap <b>Keep</b>. Don't open it: Android only takes it in Settings.</li>
  <li>Open the phone's <b>Settings</b> and search for <b>CA certificate</b>. On a Samsung it is under Security and privacy, More security settings, Install from phone storage.</li>
  <li>Android warns that your data won't be private. It says that about every certificate you add yourself. Tap <b>Install anyway</b>, unlock the phone if it asks, and pick <b>deskdeck.crt</b> in Downloads.</li>
  <li>Go back to the PC and press <b>Let a phone answer</b>.</li>
</ol>
<p>DeskDeck can use this certificate for addresses on a home network only, never for a website. From now on Android may tell you that your network could be monitored: that is about this certificate. You can take it off again in the same settings.</p>
</body></html>`;
}

const PAGE_CSS = `
  :root { color-scheme: dark; font-family: system-ui, "Segoe UI", sans-serif; background: #0b0c0f; color: #e8eaf0; }
  body { max-width: 980px; margin: 40px auto; padding: 0 24px; }
  h1 { font-size: 28px; margin: 0 0 4px; } p { color: #9aa1b2; line-height: 1.5; } p b, li b { color: #e8eaf0; }
  ol { color: #c9cede; line-height: 1.7; } .warn { color: #ffb44c; }
  a { color: #c9cede; } button, .button { background: #23262e; color: #e8eaf0; border: 1px solid #343844; border-radius: 10px; padding: 10px 16px; font: inherit; cursor: pointer; }
`;

export async function pairPageHtml(token: string, port: number, fixed: readonly string[] = [], answers: AnswerSetup | null = null): Promise<string> {
  const all = lanAddresses(fixed);
  // With a fixed address, the ones the router hands out would only lead to a pairing that stops working.
  const addrs = all[0]?.fixed ? all.slice(0, 1) : all;
  const cards = await Promise.all(
    addrs.map(async (a, i) => {
      const url = pairUrl(a.address, port, token);
      return `<section class="${i === 0 ? "best" : ""}">
        <h2>${a.fixed ? "This PC's fixed address" : i === 0 ? "Wi-Fi (most likely)" : "Other network"}: ${escapeHtml(a.name)}</h2>
        <div class="qr">${await qr(url)}</div>
        <code>${escapeHtml(url)}</code>
      </section>`;
    }),
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
${answers?.code ? '<meta http-equiv="refresh" content="2">\n' : ""}<title>Pair a phone with DeskDeck</title>
<style>${PAGE_CSS}
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px; margin-top: 24px; }
  section { background: #14161b; border: 1px solid #23262e; border-radius: 16px; padding: 18px; }
  section.best { border-color: #3d7bff; }
  h2, h3 { font-size: 14px; font-weight: 600; margin: 0 0 12px; color: #c9cede; } h2.part { font-size: 20px; margin: 48px 0 4px; color: #e8eaf0; }
  section p { font-size: 14px; }
  .qr { background: #fff; border-radius: 10px; padding: 10px; } .qr svg { display: block; width: 100%; height: auto; } .qr.small { max-width: 240px; }
  code { display: block; margin-top: 10px; font-size: 11px; word-break: break-all; color: #7d8598; } .print { white-space: nowrap; }
  form { margin-top: 32px; } form:has(+ details), section form { margin-top: 14px; } details { margin-top: 20px; color: #9aa1b2; } summary { cursor: pointer; }
</style></head><body>
<h1>Pair your phone</h1>
<p>Only this PC can open this page. The code inside these QR codes lets a phone control this computer, so don't share screenshots of it.</p>
<ol>
  <li>Connect the phone to the <b>same Wi-Fi</b> as this PC.</li>
  <li>Open the camera on the phone and scan the highlighted code. It opens in Chrome or Samsung Internet.</li>
  <li>Allow <b>Node.js</b> through Windows Firewall on <b>private</b> networks if Windows asks.</li>
  <li>In the browser menu choose <b>Add to Home screen</b>, so it opens full-screen next time.</li>
</ol>
${addrs.length === 0 ? '<p class="warn">No Wi-Fi or Ethernet address found. Is this PC connected to a network?</p>' : ""}
<div class="grid">${cards.join("\n")}</div>
${answers ? await answerSetupHtml(answers, token, port) : ""}
<form method="post" action="/pair/reset"><button type="submit">Unpair all phones (make a new code)</button></form>
</body></html>`;
}
