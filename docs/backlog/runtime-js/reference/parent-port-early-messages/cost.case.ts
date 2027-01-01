// pnpm -s test:parity cost docs/backlog/runtime-js/reference/parent-port-early-messages
// `- ` Node, `+ ` rifty; numbers of one run each. The messages wait for a preload.
const PORT = `const { parentPort: port } = require('node:worker_threads');\n`;
const files: Record<string, string> = {
  'wait.mjs': 'await new Promise((resolve) => setTimeout(resolve, 700));\n',
  // ms from the first message to the last, one listener
  'drain.cjs': `${PORT}let start; let n = 0;
port.on('message', (count) => { if (n === 0) start = performance.now(); if (++n === count) { port.postMessage((performance.now() - start).toFixed(0) + ' ms'); port.close(); } });`,
  // the same, each message taken by a new once()
  'once.cjs': `${PORT}let start; let n = 0;
const next = (count) => { if (n === 0) start = performance.now(); if (++n === count) port.postMessage((performance.now() - start).toFixed(0) + ' ms'); else port.once('message', next); };
port.once('message', next);`,
  // the longest array of waiting messages when one is taken at a time and a few always wait
  'pull.cjs': `const { push } = Array.prototype; let longest = 0;
Array.prototype.push = function (...items) { const length = Reflect.apply(push, this, items); if (items[0]?.[0]?.pull) longest = Math.max(longest, length); return length; };
${PORT}const { once } = require('node:events');
(async () => {
  for (let n = 0; n < 3000; n++) { await once(port, 'message'); await new Promise((resolve) => setTimeout(resolve, 0)); port.postMessage('next'); }
  port.postMessage('longest ' + longest);
})();`,
  // an unreferenced timer of 5 ms after the port let the thread go: fires only if something holds the thread
  'hold.cjs': `${PORT}port.on('message', () => {}); port.close();
setTimeout(() => require('node:fs').writeFileSync(__filename + '.out', ''), 5).unref();`,
  'holdOnce.cjs': `${PORT}port.once('message', () => setTimeout(() => require('node:fs').writeFileSync(__filename + '.out', ''), 5).unref());`,
};

export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: 11,
  setup: { files },
  code: `
const { Worker } = require('node:worker_threads');
const { resolve } = require('node:path');
const fs = require('node:fs');
const run = (name, count) => new Promise((done) => {
  const out = resolve(name + '.cjs.out');
  fs.rmSync(out, { force: true });
  const worker = new Worker(resolve(name + '.cjs'), { execArgv: ['--import', './wait.mjs'] });
  let sent = 0;
  const send = () => { if (sent < count) { sent++; worker.postMessage(name === 'pull' ? { pull: true } : count); } };
  for (let i = name === 'pull' ? 4 : count; i > 0; i--) send();
  let result = '';
  worker.on('message', (message) => { if (message === 'next') send(); else result = message; });
  worker.on('error', (error) => { result = 'error ' + error.message; });
  worker.on('exit', () => done(name + ' ' + count + ': ' + (name.startsWith('hold') ? (fs.existsSync(out) ? 'timer fired' : 'ended') : result)));
});
(async () => {
  for (const count of [10000, 30000, 100000]) console.log(await run('drain', count));
  console.log(await run('once', 500));
  console.log(await run('pull', 3000));
  for (let i = 0; i < 3; i++) { console.log(i, await run('hold', 20000)); console.log(i, await run('holdOnce', 20000)); }
})();
`,
};
