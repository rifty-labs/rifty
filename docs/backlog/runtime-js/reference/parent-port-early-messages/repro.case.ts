// pnpm -s test:parity repro docs/backlog/runtime-js/reference/parent-port-early-messages
// `- ` Node, `+ ` rifty; what is the same is not printed. HANG: the thread was ended after 3 s.
const WAIT = ['--import', './wait.mjs'];
const ORDER = `port.on('message', (m) => { log(m); Promise.resolve().then(() => log('promise', m)); process.nextTick(() => log('tick', m)); if (m === 'c') setTimeout(() => port.close(), 10); });`;
const DOMAIN = `const d = require('node:domain').create(); d.on('error', (e) => log('domain', e.message));
process.on('uncaughtException', (e) => log('caught', e.message));
d.run(() => port.on('message', (m) => { log(m, process.domain === d); if (m === 'c') port.close(); else throw new Error(m); }));`;
const late = (text: string) => `setTimeout(() => { ${text} }, 60);`;
/** The program, its `execArgv`. Without a preload the port is reached at once and heard after 60 ms. */
const programs: Record<string, [string, string[]]> = {
  asyncState: [
    `let state = 'init'; port.on('message', async (m) => { log(state, m); await null; state = 'ready'; if (m === 'c') port.close(); });`,
    WAIT,
  ],
  order: [ORDER, WAIT],
  orderHeardLate: [late(ORDER), []],
  throws: [
    `process.on('uncaughtException', (e) => log('caught', e.message));
port.on('message', (m) => { log(m); if (m === 'c') port.close(); else throw new Error(m); });`,
    WAIT,
  ],
  entered: [
    `const store = new (require('node:async_hooks').AsyncLocalStorage)(); process.on('uncaughtException', () => {});
port.on('message', (m) => { log(m, store.getStore()); store.enterWith(m); if (m === 'c') port.close(); else throw new Error(m); });`,
    WAIT,
  ],
  registered: [
    `const store = new (require('node:async_hooks').AsyncLocalStorage)();
store.run('listens', () => port.on('message', (m) => { log(m, store.getStore()); if (m === 'c') port.close(); }));`,
    WAIT,
  ],
  domain: [DOMAIN, WAIT],
  domainHeardLate: [late(DOMAIN), []],
  resources: [
    `port.on('message', (m) => { log(m, process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length); if (m === 'c') port.close(); });`,
    WAIT,
  ],
  replacedUnref: [
    `Object.getPrototypeOf(setTimeout(() => {})).unref = () => { throw new Error('replaced'); };
port.on('message', (m) => { log(m); if (m === 'c') port.close(); });`,
    WAIT,
  ],
  // Not B23's: on main with and without a preload.
  unreferenced: [`port.on('message', (m) => write(m)); port.unref();`, WAIT],
  unreferencedHeardLate: [late(`port.on('message', (m) => write(m)); port.unref();`), []],
  closed: [`port.on('message', (m) => { write(m); if (m === 'a') port.close(); });`, WAIT],
  closedHeardLate: [
    late(`port.on('message', (m) => { write(m); if (m === 'a') port.close(); });`),
    [],
  ],
};
const PORT = `const { parentPort: port } = require('node:worker_threads');
const log = (...parts) => port.postMessage(parts.join(' '));
const write = (m) => require('node:fs').appendFileSync(__filename + '.out', m);
`;

export default {
  kind: 'worker-env',
  expectedPhysicalWorkers: Object.keys(programs).length,
  setup: {
    files: {
      ...Object.fromEntries(
        Object.entries(programs).map(([name, [text]]) => [`${name}.cjs`, PORT + text]),
      ),
      'wait.mjs': 'await new Promise((resolve) => setTimeout(resolve, 30));\n',
    },
  },
  code: `
const { Worker } = require('node:worker_threads');
const { resolve } = require('node:path');
const { readFileSync } = require('node:fs');
const run = (name, execArgv) => new Promise((done) => {
  const worker = new Worker(resolve(name + '.cjs'), { execArgv });
  const got = [];
  for (const message of ['a', 'b', 'c']) worker.postMessage(message);
  worker.on('message', (message) => got.push(message));
  worker.on('error', (error) => got.push('error ' + error.message));
  const hang = setTimeout(() => { got.push('HANG'); worker.terminate(); }, 3000);
  worker.on('exit', () => {
    clearTimeout(hang);
    try { got.push('written ' + readFileSync(resolve(name + '.cjs.out'), 'utf8')); } catch {}
    done(name + ': ' + got.join(', '));
  });
});
(async () => {
  for (const [name, execArgv] of ${JSON.stringify(Object.entries(programs).map(([name, [, execArgv]]) => [name, execArgv]))}) console.log(await run(name, execArgv));
})();
`,
};
