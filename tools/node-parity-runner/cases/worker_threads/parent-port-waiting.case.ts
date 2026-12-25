import type { ParityCase } from '../../src/types.ts';

/** Messages the thread's `parentPort` has no listener for wait, one turn each once it has. */
const programs = {
  late: `setTimeout(() => port.on('message', (m) => {
  log(m);
  Promise.resolve().then(() => log('microtask', m));
  if (m === 'c') setTimeout(() => port.close());
}), 30);`,
  onmessage:
    'setTimeout(() => { port.onmessage = (e) => { log(e.data); if (e.data === "c") port.close(); }; }, 30);',
  order: `setTimeout(() => {
  port.on('message', (m) => { log(m); if (m === 'c') port.close(); });
  log('sync');
  Promise.resolve().then(() => log('microtask'));
  process.nextTick(() => log('tick'));
}, 30);`,
  once: `port.once('message', (m) => log('once', m));
setTimeout(() => port.on('message', (m) => { log('on', m); if (m === 'c') port.close(); }), 60);`,
  throws: `setTimeout(() => {
  process.on('uncaughtException', (e) => log('caught', e.message));
  port.on('message', (m) => { log(m); if (m === 'c') port.close(); else throw new Error(m); });
}, 30);`,
  closes: "setTimeout(() => port.on('message', (m) => { log(m); port.close(); }), 30);",
  closesOnmessage:
    'setTimeout(() => { port.onmessage = (e) => { log(e.data); port.close(); }; }, 30);',
  listensAgain: `setTimeout(() => port.on('message', (m) => {
  log(m);
  port.close();
  port.on('message', (n) => log('again', n));
  setTimeout(() => port.on('message', (n) => log('later', n)), 20);
}), 30);`,
  listensClosed: `setTimeout(() => {
  port.close();
  port.on('message', (m) => log(m));
  port.onmessage = (e) => log(e.data);
  setTimeout(() => {}, 40);
}, 30);`,
  none: 'setTimeout(() => {}, 30);',
};
const PORT = `const { parentPort: port } = require('node:worker_threads');
const log = (...parts) => port.postMessage(parts.join(' '));
`;

export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: 11,
  setup: {
    files: {
      ...Object.fromEntries(
        Object.entries(programs).map(([name, text]) => [`${name}.cjs`, PORT + text]),
      ),
      'preload.mjs': `import { isMainThread } from 'node:worker_threads';
if (!isMainThread) await new Promise((resolve) => setTimeout(resolve, 30));
`,
      'preloaded.cjs': `${PORT}port.on('message', (m) => { log(m); if (m === 'c') port.close(); });`,
    },
  },
  code: `
const { Worker } = require('node:worker_threads');
const { resolve } = require('node:path');
const run = (name, options) => new Promise((done) => {
  const worker = new Worker(resolve(name + '.cjs'), options);
  const got = [];
  for (const message of ['a', 'b', 'c']) worker.postMessage(message);
  worker.on('message', (message) => got.push(message));
  worker.on('exit', (code) => done([name, code, got]));
});
(async () => {
  for (const name of ${JSON.stringify(Object.keys(programs))}) console.log(JSON.stringify(await run(name)));
  const execArgv = ['--import', './preload.mjs'];
  console.log(JSON.stringify(await run('preloaded', { execArgv })));
})();
`,
} satisfies ParityCase;
