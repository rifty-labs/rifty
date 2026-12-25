/** `getGlobalDispatcher().close()`/`.destroy()` of npm undici, by the slot it shares with `fetch`. */
import type { ParityCase } from '../../src/types.ts';

const program = `
const http = require('node:http');
const server = http.createServer((req, res) => {
  if (req.url === '/hang') return;
  setTimeout(() => res.end('ok'), 50);
});
server.listen(0, async () => {
  const base = 'http://127.0.0.1:' + server.address().port;
  const shown = (error) => [error.name, error.message, error.code].join(' ');
  const row = async (name, run) => {
    try { console.log(name, JSON.stringify(await run())); }
    catch (error) { console.log(name, shown(error), error.cause && shown(error.cause)); }
  };
  const text = async (path = '/') => (await fetch(base + path)).text();
  await row('before', () => text());
  const dispatcher = globalThis[Symbol.for('undici.globalDispatcher.1')];
  const order = [];
  if (process.argv[2] === 'close') {
    const running = text().then((body) => order.push('answered ' + body));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await row('close', async () => { await dispatcher.close(); order.push('closed'); });
    await running;
    console.log(order.join(', '));
  } else {
    const running = row('running', () => text('/hang'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    await row('destroy', () => new Promise((resolve) => dispatcher.destroy(null, () => resolve('called back'))));
    await running;
  }
  await row('after', () => text());
  await row('outside, after', async () => (await fetch('http://outside.test/')).status);
  await row('again', () => dispatcher.close());
  await row('destroyed again', () => dispatcher.destroy());
  server.closeAllConnections();
  server.close();
});
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 3,
  drainCapMs: 10_000,
  setup: { files: { 'program.cjs': program } },
  code: `
    const { fork } = require('node:child_process');
    // Its own dispatcher in each process: the last one's still serves.
    const run = (how, next) => {
      const child = fork('program.cjs', [how], { silent: true });
      let output = '';
      child.stdout.on('data', (chunk) => { output += chunk; });
      child.stderr.on('data', (chunk) => { output += chunk; });
      child.on('close', (code) => { console.log(how + '\\n' + output + 'exit ' + code); next && next(); });
    };
    run('close', () => run('destroy', () => run('close')));
  `,
};

export default c;
