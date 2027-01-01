// B12: a command that ends beside the page's server takes none of its answers with it (ADR-0748). In Node the
// page is another process, so every request gets its whole answer, whatever the command did meanwhile.
import { spawnSync } from 'node:child_process';
import { expect, test } from './fixtures/test.ts';

const COMMANDS = 50;
const PORT = 4588;
/** Each ends its answer over steps of its own: a tick, a stream's, a timer's, an `await`, the network's. */
const WAYS = `{
  once: (q, s) => s.end('ok'),
  post: (q, s) => { q.resume(); q.on('end', () => s.end('ok')); },
  tick: (q, s) => setTimeout(() => process.nextTick(() => s.end('ok')), 1),
  turns: (q, s) => { let n = 0; const go = () => (++n === 30 ? s.end('ok') : setImmediate(() => process.nextTick(go))); go(); },
  pipe: (q, s) => Readable.from(['o', 'k']).pipe(s),
  write: (q, s) => setTimeout(() => s.write('o', () => s.end('k')), 1),
  awaits: async (q, s) => { for await (const c of q); await new Promise((r) => setImmediate(r)); s.end('ok'); },
  outside: async (q, s) => s.end(await (await fetch('https://outside.test/')).text()),
}`;
const PAGE = `const http = require('node:http'), fs = require('node:fs'), zlib = require('node:zlib');
const { createHash, randomBytes } = require('node:crypto');
const { Readable } = require('node:stream'), { AsyncResource } = require('node:async_hooks');
const ways = ${WAYS};
const server = http.createServer((q, s) => {
  if (q.url === '/') return void s.writeHead(200, { 'content-type': 'text/html' }).end(\`<script>
const socket = new WebSocket(location.href.replace('http', 'ws')); const waiting = [];
window.up = new Promise((done) => { socket.onopen = done; }); socket.onmessage = ({ data }) => waiting.shift()(data);
window.say = () => new Promise((done) => { waiting.push(done); socket.send('ok'); });
</script>\`);
  if (q.url === '/told') return void s.end(JSON.stringify(globalThis.told));
  ways[q.url.slice(1)](q, s);
});
server.on('upgrade', (q, socket) => {
  const accept = createHash('sha1').update(q.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: ' + accept + '\\r\\n\\r\\n');
  // A masked text frame of under 126 bytes, sent back a tick later.
  socket.on('data', (d) => { if ((d[0] & 15) !== 1) return; const text = d.subarray(6, 6 + (d[1] & 127)).map((byte, i) => byte ^ d[2 + (i & 3)]); process.nextTick(() => socket.write(Buffer.concat([Buffer.from([129, text.length]), text]))); });
});
// Steps of the page's own, taken in the turn of a command's 'exit'.
const steps = {
  tick: (done) => process.nextTick(done),
  timer: (done) => setTimeout(done, 1),
  immediate: (done) => setImmediate(() => process.nextTick(done)),
  stream: (done) => Readable.from(['x']).on('end', done).resume(),
  file: (done) => fs.readFile('/app/main.cjs', done),
  files: (done) => fs.promises.readFile('/app/main.cjs').then(() => done()),
  zlib: (done) => zlib.deflate('x', done),
  random: (done) => randomBytes(8, done),
  outside: (done) => fetch('https://outside.test/').then(() => done()),
};
globalThis.told = { asked: 0, left: {} };
globalThis.askPage = AsyncResource.bind(() => {
  for (const [name, step] of Object.entries(steps)) { told.asked++; told.left[name] = (told.left[name] ?? 0) + 1; step(() => { if (--told.left[name] === 0) delete told.left[name]; }); }
});
server.listen(${PORT}); void 0`;
const ENDS = {
  'of itself': '',
  'by exit()': 'process.exit(3);',
  'by a throw': "throw new Error('x');",
};

for (const [name, end] of Object.entries(ENDS))
  test(`no-COI: ${COMMANDS} commands end ${name} beside the page's server; every answer of it comes`, async ({
    page,
  }) => {
    test.setTimeout(180_000);
    await page.route('https://outside.test/**', (route) =>
      route.fulfill({ body: 'ok', headers: { 'access-control-allow-origin': '*' } }),
    );
    await page.goto('/no-coi-harness.html');
    const seen = await page.evaluate(
      async ({ root, PAGE, PORT, COMMANDS, ways, source }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          await project.fs.writeFile('main.cjs', source);
          const told = new Promise<string>((resolve) =>
            sandbox.runtime.on(
              (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
                for (const open of event.ports ?? [])
                  if (open.port === PORT) resolve(open.previewUrl);
              },
            ),
          );
          const evaluated = await sandbox.runtime.eval(PAGE);
          if (!evaluated.ok) throw new Error(evaluated.error?.message);
          const base = await told;
          const frame = document.createElement('iframe');
          frame.src = base;
          const loaded = new Promise((done) => frame.addEventListener('load', done));
          document.body.append(frame);
          await loaded;
          const view = frame.contentWindow as Window & {
            up?: Promise<void>;
            say?(): Promise<string>;
          };
          await view.up;
          const asked: { way: string; text?: string }[] = [];
          const note = (way: string, answer: Promise<string>): void => {
            const one: { way: string; text?: string } = { way };
            asked.push(one);
            void answer.then(
              (text) => {
                one.text = text;
              },
              (error) => {
                one.text = String(error);
              },
            );
          };
          const workers = new Set<string>();
          const codes = new Set<number | null>();
          let on = true;
          const ask = async () => {
            while (on) {
              for (const way of ways)
                note(
                  way,
                  fetch(base + way, { method: 'POST', body: 'x' }).then((r) => r.text()),
                );
              note('socket', view.say!());
              await new Promise((done) => setTimeout(done, 15));
            }
          };
          const asking = ask();
          for (let n = 0; n < COMMANDS; n++) {
            const { exitCode, worker } = await project.run('node main.cjs').completion;
            workers.add(worker);
            codes.add(exitCode);
            if (worker !== 'retained') break;
          }
          on = false;
          await asking;
          // One that never comes is told by the time the others took, and more.
          const until = Date.now() + 10_000;
          const inside = async (): Promise<{ asked: number; left: Record<string, number> }> => {
            const text = await (await fetch(`${base}told`)).text();
            if (text.startsWith('{')) return JSON.parse(text);
            throw new Error(`${text} (Worker ${[...workers]}, exit codes ${[...codes]})`);
          };
          let own = await inside();
          while (Date.now() < until) {
            if (Object.keys(own.left).length === 0 && asked.every(({ text }) => text !== undefined))
              break;
            await new Promise((done) => setTimeout(done, 100));
            own = await inside();
          }
          const wrong = asked
            .filter(({ text }) => text !== 'ok')
            .map(({ way, text }) => `${way} ${text}`);
          return {
            workers: [...workers],
            codes: [...codes],
            wrong,
            enough: asked.length >= COMMANDS,
            own,
          };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd().replaceAll('\\', '/'),
        PAGE,
        PORT,
        COMMANDS,
        ways: ['once', 'post', 'tick', 'turns', 'pipe', 'write', 'awaits', 'outside'],
        // Requests that come meanwhile are heard in the turns right behind the exit.
        source: `process.on('exit', () => { askPage(); const until = Date.now() + 20; while (Date.now() < until); }); ${end}`,
      },
    );
    expect(seen).toEqual({
      workers: ['retained'],
      codes: [{ 'of itself': 0, 'by exit()': 3, 'by a throw': 1 }[name]],
      wrong: [],
      enough: true,
      own: { asked: COMMANDS * 9, left: {} },
    });
  });

// Its dead code would still be called with the answer, so the realm goes, and the page's server with it (compat process.md).
for (const how of ['is stopped', 'exits'] as const)
  test(`no-COI: a command that ${how} with its request to the page's server unanswered costs the Worker`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto('/no-coi-harness.html');
    const seen = await page.evaluate(
      async ({ root, how, source }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          await project.fs.writeFile('main.cjs', source);
          await sandbox.runtime.eval(
            "require('node:http').createServer((q, s) => s.write('head')).listen(4589); void 0",
          );
          const run = project.run('node main.cjs');
          await new Promise<void>((up) =>
            run.onOutput(({ chunk }: { chunk: string }) => {
              if (chunk.includes('up')) up();
            }),
          );
          const { exitCode, worker } = await (how === 'is stopped' ? run.stop() : run.completion);
          return { exitCode, worker };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd().replaceAll('\\', '/'),
        how,
        source: `require('node:http').get({ port: 4589 }, (r) => { console.log('up'); r.resume(); ${how === 'exits' ? 'setTimeout(() => process.exit(3), 20);' : ''} });`,
      },
    );
    expect(seen).toEqual({ exitCode: how === 'exits' ? 3 : 130, worker: 'replaced' });
  });

/** What ADR-0636 §5 costs a program with async frames on, told apart from Node's by its output. */
const FRAMES = `const out = {}; const jobs = [];
const deep = async () => { await null; throw new Error('deep'); };
const outer = async () => { await Promise.all([1, deep()]); };
outer().catch((error) => { out.stack = error.stack.split('\\n').map((line) => line.trim().split(' (/')[0]); });
let reads = 0; Promise.resolve({ get then() { reads++; return undefined; } }).then(() => { out.reads = reads; });
async function* numbers() { yield 1; }
const one = numbers(); one.next(); one.return({ then(done) { jobs.push('thenable'); done(5); } }).then(() => jobs.push('returned'));
let job = Promise.resolve(); for (let n = 0; n < 6; n++) job = job.then(() => jobs.push(n));
setTimeout(() => { out.jobs = jobs.join(); console.log(JSON.stringify(out)); }, 20);`;

test('no-COI: a command beside the page differs from Node where one that reads AsyncLocalStorage does; beside no page it does not', async ({
  page,
}) => {
  const node = spawnSync(process.execPath, ['-e', FRAMES], { encoding: 'utf8' }).stdout;
  await page.goto('/no-coi-harness.html');
  const seen = await page.evaluate(
    async ({ root, FRAMES }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const run = async (source: string, evaluated: boolean): Promise<string> => {
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          if (evaluated) await sandbox.runtime.eval('void 0');
          await sandbox.fs.writeFile('/app/main.cjs', source);
          return (await sandbox.project({ root: '/app' }).run('node main.cjs').completion).stdout;
        } finally {
          sandbox.dispose();
        }
      };
      return {
        alone: await run(FRAMES, false),
        beside: await run(FRAMES, true),
        reads: await run(`new (require('node:async_hooks').AsyncLocalStorage)(); ${FRAMES}`, false),
      };
    },
    { root: process.cwd().replaceAll('\\', '/'), FRAMES },
  );
  const text = (line: string) =>
    JSON.parse(line) as { stack: string[]; reads: number; jobs: string };
  expect(text(seen.alone)).toEqual({ ...text(node), stack: text(seen.alone).stack });
  expect(text(seen.alone).stack).toContainEqual(
    expect.stringContaining('at async Promise.all (index 1)'),
  );
  expect(text(node).stack).toContainEqual(
    expect.stringContaining('at async Promise.all (index 1)'),
  );
  expect(seen.beside).toBe(seen.reads);
  expect(text(seen.beside)).toEqual({
    stack: ['Error: deep', 'at deep'],
    reads: 2,
    jobs: 'thenable,0,1,returned,2,3,4,5',
  });
});

// A `MessagePort` tells the page's code in no frame: nobody knows whose the timer it arms is. Cut by a command's
// end, in its last turns too, it costs the Worker; the answer never hangs beside a Worker that stays (ADR-0748 §3).
for (const [how, end] of [
  ['exits', 'setTimeout(() => process.exit(3), 250);'],
  ['throws', "setTimeout(() => { throw new Error('x'); }, 250);"],
] as const)
  test(`no-COI: the page answers over a MessagePort, a command beside it ${how}: the Worker goes with the answer`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.goto('/no-coi-harness.html');
    const seen = await page.evaluate(
      async ({ root, source }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          await project.fs.writeFile('main.cjs', source);
          const told = new Promise<string>((resolve) =>
            sandbox.runtime.on(
              (event: { type: string; ports?: { port: number; previewUrl: string }[] }) => {
                for (const open of event.ports ?? [])
                  if (open.port === 4590) resolve(open.previewUrl);
              },
            ),
          );
          await sandbox.runtime.eval(`require('node:http').createServer((q, s) => {
  let n = 0; s.write('head'); const { port1, port2 } = new MessageChannel();
  port2.onmessage = () => setTimeout(() => { if (++n === 40) return void s.end('tail'); s.write('x'); port1.postMessage(0); }, 30);
  port1.postMessage(0);
}).listen(4590); void 0`);
          const base = await told;
          const run = project.run('node main.cjs');
          await new Promise<void>((up) =>
            run.onOutput(({ chunk }: { chunk: string }) => {
              if (chunk.includes('up')) up();
            }),
          );
          await (await fetch(base)).body!.getReader().read();
          const { exitCode, worker } = await run.completion;
          return { exitCode, worker };
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd().replaceAll('\\', '/'),
        source: `console.log('up'); setInterval(() => {}, 1000); ${end}`,
      },
    );
    expect(seen).toEqual({ exitCode: how === 'exits' ? 3 : 1, worker: 'replaced' });
  });
