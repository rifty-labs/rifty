// node docs/backlog/net/reference/preview-messages-in-a-debugger-pause.mjs [alone]
// A Worker sends a page 400 messages each way while the page opens windows. Playwright pauses the page's
// process at each; `alone`: the same Chromium with no debugger.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const page = `<!doctype html><script>
const send = (p) => { let i = 0; const t = setInterval(() => { p.postMessage(i++); if (i === 400) clearInterval(t); }, 5); };
const worker = (text) => new Worker(URL.createObjectURL(new Blob(['const send = ' + send + ';' + text])));
(async () => {
  let channel = 0, port = 0, windows = 0;
  new BroadcastChannel('b').onmessage = () => { channel++; };
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port++; };
  worker('send(new BroadcastChannel("b"))');
  worker('onmessage = (e) => send(e.ports[0])').postMessage(0, [port2]);
  for (const end = performance.now() + 1800; performance.now() < end; windows++) {
    open('about:blank')?.close();
    await new Promise((r) => setTimeout(r, 40));
  }
  await new Promise((r) => setTimeout(r, 2500));
  fetch('/' + JSON.stringify({ windows, sent: 400, BroadcastChannel: channel, MessagePort: port }), { method: 'POST' });
})();</script>`;
const said = Promise.withResolvers();
const server = http.createServer((req, res) => {
  if (req.method === 'POST') said.resolve(decodeURIComponent(req.url.slice(1)));
  res.setHeader('content-type', 'text/html').end(page);
});
await once(server.listen(0, '127.0.0.1'), 'listening');
const url = `http://127.0.0.1:${server.address().port}/`;
if (process.argv[2] === 'alone') {
  const dir = mkdtempSync(join(tmpdir(), 'pause-'));
  const args = [
    '--headless=new',
    '--no-sandbox',
    '--disable-popup-blocking',
    `--user-data-dir=${dir}`,
  ];
  const browser = spawn(chromium.executablePath(), [...args, url], { stdio: 'ignore' });
  const gone = once(browser, 'exit');
  console.log('alone', await said.promise);
  browser.kill('SIGKILL');
  await gone;
  rmSync(dir, { recursive: true, force: true, maxRetries: 9, retryDelay: 200 });
} else {
  const browser = await chromium.launch();
  await (await browser.newPage()).goto(url);
  console.log(`Playwright, Chromium ${browser.version()}`, await said.promise);
  await browser.close();
}
server.close();
server.closeAllConnections();
