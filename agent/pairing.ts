// Pairing: which address the phone should use, the QR code, and the PC-only /pair page.

import os from "node:os";
import QRCode from "qrcode";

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

export async function pairPageHtml(token: string, port: number, fixed: readonly string[] = []): Promise<string> {
  const all = lanAddresses(fixed);
  // With a fixed address, the ones the router hands out would only lead to a pairing that stops working.
  const addrs = all[0]?.fixed ? all.slice(0, 1) : all;
  const usb = pairUrl("localhost", port, token);
  const cards = await Promise.all(
    addrs.map(async (a, i) => {
      const url = pairUrl(a.address, port, token);
      const svg = await QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "L" });
      return `<section class="${i === 0 ? "best" : ""}">
        <h2>${a.fixed ? "This PC's fixed address" : i === 0 ? "Wi-Fi (most likely)" : "Other network"}: ${escapeHtml(a.name)}</h2>
        <div class="qr">${svg}</div>
        <code>${escapeHtml(url)}</code>
      </section>`;
    }),
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair a phone with DeskDeck</title>
<style>
  :root { color-scheme: dark; font-family: system-ui, "Segoe UI", sans-serif; background: #0b0c0f; color: #e8eaf0; }
  body { max-width: 980px; margin: 40px auto; padding: 0 24px; }
  h1 { font-size: 28px; margin: 0 0 4px; } p { color: #9aa1b2; line-height: 1.5; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 20px; margin-top: 24px; }
  section { background: #14161b; border: 1px solid #23262e; border-radius: 16px; padding: 18px; }
  section.best { border-color: #3d7bff; }
  h2 { font-size: 14px; font-weight: 600; margin: 0 0 12px; color: #c9cede; }
  .qr { background: #fff; border-radius: 10px; padding: 10px; } .qr svg { display: block; width: 100%; height: auto; }
  code { display: block; margin-top: 10px; font-size: 11px; word-break: break-all; color: #7d8598; }
  ol { color: #c9cede; line-height: 1.7; } .warn { color: #ffb44c; }
  form { margin-top: 32px; } button { background: #23262e; color: #e8eaf0; border: 1px solid #343844; border-radius: 10px; padding: 10px 16px; font: inherit; cursor: pointer; }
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
<p style="margin-top:28px">USB instead of Wi-Fi: with <code style="display:inline">adb reverse tcp:${port} tcp:${port}</code> the phone can open <code style="display:inline">${escapeHtml(usb)}</code>.</p>
<form method="post" action="/pair/reset"><button type="submit">Unpair all phones (make a new code)</button></form>
</body></html>`;
}
