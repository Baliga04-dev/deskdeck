// What the phone gets between Windows starting and you signing in: a page that says the PC is on, and that turns into
// the deck by itself. Windows runs this as its least-privileged account (see windows-setup.ps1), so it stands alone:
// it knows no pairing code, controls nothing, and imports nothing from the folders DeskDeck can be edited in.
//   node waiting.ts [port]

import { createServer } from "node:http";

const port = Number(process.argv[2] ?? 8765);

const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#000000"><title>DeskDeck</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; min-height: 100svh; display: grid; place-content: center; gap: 12px; padding: 24px; box-sizing: border-box;
    background: #000; color: #f2f4f8; font-family: system-ui, sans-serif; text-align: center; }
  h1 { margin: 0; font-size: 32px; font-weight: 600; } p { margin: 0; font-size: 18px; line-height: 1.4; color: #a3abba; }
</style></head><body>
<h1>Your PC is on</h1>
<p>Sign in to Windows and your deck opens here by itself.</p>
<script>
  // The real deck has app.js; this page's server doesn't. The address, pairing code included, stays as it is.
  setInterval(async () => {
    try { if ((await fetch("/app.js", { method: "HEAD", cache: "no-store" })).ok) location.reload(); } catch {}
  }, 1500);
</script></body></html>`;

const server = createServer((req, res) => {
  const page = (req.method === "GET" || req.method === "HEAD") && (req.url ?? "/").split("?")[0] === "/";
  res.writeHead(page ? 200 : 503, {
    "Content-Type": page ? "text/html; charset=utf-8" : "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    Connection: "close",
  });
  res.end(page ? PAGE : "Waiting for you to sign in to Windows\n");
});
// The deck is already there (someone signed in first): nothing left to do.
server.once("error", () => process.exit(0));
server.listen(port, "0.0.0.0");
