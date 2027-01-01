import type { ParityCase } from '../../src/types.ts';

/**
 * Messages that came while a preload waited, before the program first reached `parentPort`. Node gives each
 * a turn; rifty gives all in one: microtasks and ticks come after the last. Declared for the programs of
 * `LATE`, backlog `runtime-js/parent-port-early-messages-one-turn`; its `reference/` has those that hang.
 */
const programs = {
  asyncState: `let state = 'init';
port.on('message', async (m) => { log(state, m); await Promise.resolve(); state = 'ready'; if (m === 'c') port.close(); });`,
  microtask: `port.on('message', (m) => { log(m); Promise.resolve().then(() => { log('microtask', m); if (m === 'c') port.close(); }); });`,
  tick: `port.on('message', (m) => { log(m); process.nextTick(() => { log('tick', m); if (m === 'c') port.close(); }); });`,
  onmessage: `port.onmessage = (e) => { log(e.data); Promise.resolve().then(() => { log('microtask', e.data); if (e.data === 'c') port.close(); }); };`,
  // As Node's: what a turn of rifty's own must not bring to the program; `domain` and `replaced` seen in forms of a fix.
  registered: `const store = new (require('node:async_hooks').AsyncLocalStorage)();
store.run('listens', () => port.on('message', (m) => { log(m, store.getStore()); if (m === 'c') port.close(); }));`,
  domain: `const domain = require('node:domain').create();
domain.run(() => port.on('message', (m) => { log(m, process.domain === domain); if (m === 'c') port.close(); }));`,
  resources: `port.on('message', (m) => { log(m, process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length); if (m === 'c') port.close(); });`,
  replaced: `Object.getPrototypeOf(setTimeout(() => {})).unref = () => { throw new Error('replaced'); };
port.on('message', (m) => { log(m); if (m === 'c') port.close(); });`,
  fatal: `port.on('message', (m) => { log(m); throw new Error(m); });`,
};
const LATE = ['asyncState', 'microtask', 'tick', 'onmessage'];
const PORT = `const { parentPort: port } = require('node:worker_threads');
const log = (...parts) => port.postMessage(parts.join(' '));
`;
const runs = [
  ...Object.keys(programs).map((name) => [name, ['--import', './wait.mjs']]),
  ['asyncState', ['--import', './tla.mjs']],
];

/** Node's line of a `LATE` program as rifty gives it. */
function inOneTurn(line: string): string {
  const [name, execArgv, code, got, errors] = JSON.parse(line) as [
    string,
    string,
    number,
    string[],
    string[],
  ];
  if (!LATE.includes(name)) return line;
  const messages = got.filter((part) => !/^(microtask|tick) /.test(part));
  const after = got.filter((part) => !messages.includes(part));
  const late = [...messages.map((part) => part.replace('ready', 'init')), ...after];
  return JSON.stringify([name, execArgv, code, late, errors]);
}

export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: runs.length,
  nodeDeclared: (node) => node.replace(/^.+$/gm, (line) => inOneTurn(line)),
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
