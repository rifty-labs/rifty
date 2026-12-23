import { type Page, expect, test } from '@playwright/test';
import {
  bootProjectFiles,
  expectTerminalContains,
  expectViteDevServerReady,
  openShellTerminal,
  runTerminalLine,
  terminalBuffer,
} from './helpers/playground.ts';

// Echo-confirmed line entry (copied from node-command.spec.ts): a keystroke that
// lands during a snapshot-republish re-render is silently dropped, so type, wait
// for the `> <line>` echo, and retry — bounded so a one-shot `listen()` never
// double-runs into EADDRINUSE.
function echoRe(line: string): RegExp {
  return new RegExp(`> ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
}
async function runLineConfirmed(page: Page, line: string): Promise<void> {
  const re = echoRe(line);
  const echoed = async (): Promise<boolean> => re.test(await terminalBuffer(page));
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await echoed()) return;
    await runTerminalLine(page, line);
    try {
      await expect.poll(echoed, { timeout: 6_000, intervals: [300, 600, 1_000] }).toBe(true);
      return;
    } catch {
      /* echo dropped in a re-render — retry */
    }
  }
  throw new Error(`command line never echoed after retries: ${line}`);
}

// `/block` answers, then keeps its thread busy: a client of that time waits, as in Node.
const API_SRC =
  'import http from "node:http"; http.createServer((req, res) => { if (req.url === "/block") setTimeout(() => { const t = Date.now(); while (Date.now() - t < 1500); console.log("XREALM-UNBLOCKED"); }, 50); res.setHeader("content-type", "application/json"); res.end(JSON.stringify([{ id: 1, name: "ada" }])); }).listen(4101);';

// A run-to-completion CLIENT in its OWN supervised-child realm: http.get to the
// api's port, which lives in a DIFFERENT realm's registry — so it MUST cross
// realms via the preview broker (ADR-0180) to reach it.
const CLIENT_SRC =
  'import http from "node:http"; http.get("http://localhost:4101/users", (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => { console.log("XREALM-GOT:" + b); process.exit(0); }); }).on("error", (e) => { console.log("XREALM-ERR:" + e.message); process.exit(1); });';

// Nothing but its request holds this process while the server is busy.
const BUSY_CLIENT_SRC =
  'import http from "node:http"; const get = (path, then) => http.get({ port: 4101, path, agent: false }, (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => then(b)); }).on("error", (e) => console.log("XBUSY-ERR:" + e.message)); process.on("exit", (code) => console.log("XBUSY-EXIT:" + code)); get("/block", () => setTimeout(() => get("/users", (b) => console.log("XBUSY-GOT:" + b)), 200));';

// The first turn after the port opened already keeps the server's thread: the usual build on start.
const FIRST_SRC =
  'import http from "node:http"; import { fork } from "node:child_process"; if (process.argv[2]) http.createServer((req, res) => res.end("built")).listen(4102, () => { process.send("up"); const t = Date.now(); while (Date.now() - t < 1500); }); else { const child = fork("first.mjs", ["server"]); child.once("message", () => http.get({ port: 4102, agent: false }, (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => { console.log("XFIRST:" + b); child.kill(); }); }).on("error", (e) => { console.log("XFIRST:" + e.message); child.kill(); })); }';

/**
 * Cross-realm `http.request`/`get` loopback end-to-end (ADR-0180), chromium/COI.
 *
 * Proves the REAL two-realm hop that the in-process unit/integration tests
 * cannot: an `http.get` issued from one supervised-child `node` realm reaches an
 * `http` server listening in a SEPARATE supervised-child realm, over the live
 * preview `BroadcastChannel` (the server side registers `serveCrossRealmPreview`
 * per `listen()`; the client side probes it), and the gateway reads the body
 * with the canonical `b += chunk` idiom. (No-listener `ECONNREFUSED` and SSE
 * chunk-by-chunk delivery are proven over the real BroadcastChannel transport in
 * the net unit/integration tests; this e2e covers the real supervised-child hop.)
 */
test.describe('cross-realm http loopback between two node realms (ADR-0180)', () => {
  test('http.get reaches an http server in a sibling supervised-child realm', async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== 'chromium', 'workspace owner is COI/SAB-gated — chromium only');
    test.setTimeout(180_000);
    page.on('pageerror', (err) => console.log('[pageerror]', err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log('[console.error]', msg.text());
    });
    await bootProjectFiles(page);

    await page.waitForFunction(() => navigator.serviceWorker.controller !== null, undefined, {
      timeout: 15_000,
    });
    // Wait for the retained primary run, stop it, then reuse that exact session.
    await expectViteDevServerReady(page);
    await page.locator('.rf-terminal-slot[data-active="true"] [data-testid="terminal"]').click();
    await page.keyboard.press('Control+c');
    await expect(page.locator('.rf-terminal-tab[data-active="true"]')).toHaveAttribute(
      'data-running',
      'false',
      { timeout: 15_000 },
    );
    await expect.poll(() => terminalBuffer(page), { timeout: 10_000 }).toMatch(/>\s*$/u);

    // API server (realm A) — listens on 4101 in the active session's supervised child.
    await runLineConfirmed(page, `echo '${API_SRC}' > api.js`);
    await runLineConfirmed(page, 'node api.js');

    // The owner registered the api port → switcher gains :4101. This also proves
    // `serveCrossRealmPreview(4101)` is live (the server side of the hop).
    const switcher = page.locator('.rf-preview__switcher');
    await expect(switcher).toBeVisible({ timeout: 60_000 });
    await expect(switcher.locator('option', { hasText: ':4101' })).toHaveCount(1, {
      timeout: 30_000,
    });

    // client (realm B) — a SECOND supervised child. Its http.get to 4101 misses
    // realm B's registry → crosses to realm A via the broker.
    await openShellTerminal(page);
    await runLineConfirmed(page, `echo '${CLIENT_SRC}' > client.js`);
    await runLineConfirmed(page, 'node client.js');

    // The api's JSON came back across the realm hop, decoded utf8 (the gateway's
    // canonical `b += chunk` read) — proving the success branch (which then
    // process.exit(0)s). The error branch would print `XREALM-ERR:<msg>` instead.
    await expectTerminalContains(page, /XREALM-GOT:\[\{"id":1,"name":"ada"\}\]/, 60_000);

    await runLineConfirmed(page, `echo '${BUSY_CLIENT_SRC}' > busy.js`);
    await runLineConfirmed(page, 'node busy.js');
    await expectTerminalContains(page, /XBUSY-EXIT:0/, 60_000);
    expect(await terminalBuffer(page)).toMatch(/XBUSY-GOT:\[\{"id":1,"name":"ada"\}\]/);

    await runLineConfirmed(page, `echo '${FIRST_SRC}' > first.mjs`);
    await runLineConfirmed(page, 'node first.mjs');
    await expectTerminalContains(page, /XFIRST:(?:built|connect|read|socket)/, 60_000);
    expect(await terminalBuffer(page)).toMatch(/XFIRST:built/);
  });
});
