import type { ParityCase } from '../../src/types.ts';

/**
 * Messages that came while a preload waited, before the program first reached `parentPort`: one turn
 * each — microtasks and ticks between them, a throw in one loses none of the rest. The order of ticks
 * against promise jobs in a browser: node-file row `worker-early-messages`.
 */
const programs = {
  asyncState: `let state = 'init';
port.on('message', async (m) => { log(state + m); await Promise.resolve(); state = 'ready'; if (m === 'c') port.close(); });`,
  microtask: `port.on('message', (m) => { log(m); Promise.resolve().then(() => { log('microtask', m); if (m === 'c') port.close(); }); });`,
  tick: `port.on('message', (m) => { log(m); process.nextTick(() => { log('tick', m); if (m === 'c') port.close(); }); });`,
  throws: `process.on('uncaughtException', (e) => log('caught', e.message));
port.on('message', (m) => { log(m); if (m === 'c') port.close(); else throw new Error(m); });`,
  context: `const store = new (require('node:async_hooks').AsyncLocalStorage)();
process.on('uncaughtException', () => {});
port.on('message', (m) => { log(m, store.getStore()); store.enterWith(m); if (m === 'c') port.close(); else throw new Error(m); });`,
  // The turns are rifty's: no context of the one who listens, no resource of the program's, no method it replaced.
  registered: `const store = new (require('node:async_hooks').AsyncLocalStorage)();
store.run('listens', () => port.on('message', (m) => { log(m, store.getStore()); if (m === 'c') port.close(); }));`,
  resources: `port.on('message', (m) => { log(m, process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length); if (m === 'c') port.close(); });`,
  replaced: `Object.getPrototypeOf(setTimeout(() => {})).unref = () => { throw new Error('replaced'); };
port.on('message', (m) => { log(m); if (m === 'c') port.close(); });`,
  fatal: `port.on('message', (m) => { log(m); throw new Error(m); });`,
  onmessage: `port.onmessage = (e) => { log(e.data); Promise.resolve().then(() => { log('microtask', e.data); if (e.data === 'c') port.close(); }); };`,
};
const PORT = `const { parentPort: port } = require('node:worker_threads');
const log = (...parts) => port.postMessage(parts.join(' '));
`;
const runs = [
  ...Object.keys(programs).map((name) => [name, ['--import', './wait.mjs']]),
  ['asyncState', ['--import', './tla.mjs']],
];

export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: runs.length,
  setup: {
    files: {
      ...Object.fromEntries(
        Object.entries(programs).map(([name, text]) => [`${name}.cjs`, PORT + text]),
      ),
      // Never touches worker_threads: the port is first reached by the program.
      'wait.mjs': 'await new Promise((resolve) => setTimeout(resolve, 30));\n',
      'tla.mjs': `await null;
const { readFile } = await import('node:fs/promises');
await readFile(new URL(import.meta.url));
`,
    },
  },
  code: `
const { Worker } = require('node:worker_threads');
const { resolve } = require('node:path');
const run = (name, execArgv) => new Promise((done) => {
  const worker = new Worker(resolve(name + '.cjs'), { execArgv });
  const got = [];
  const errors = []; // apart: Node tells a last message and the error after it in either order
  for (const message of ['a', 'b', 'c']) worker.postMessage(message);
  worker.on('message', (message) => got.push(message));
  worker.on('error', (error) => errors.push(error.message));
  worker.on('exit', (code) => done([name, execArgv.join(' '), code, got, errors]));
});
(async () => {
  for (const [name, execArgv] of ${JSON.stringify(runs)}) console.log(JSON.stringify(await run(name, execArgv)));
})();
`,
} satisfies ParityCase;
