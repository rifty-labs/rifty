import { readFileSync } from 'node:fs';
import {
  RESTART_FLUSH_TIMEOUT_MS,
  RESTART_LIVENESS_TIMEOUT_MS,
} from '../../packages/rifty/src/sandbox-restart.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { nativeReplicaProbeSource } from './fixtures/native-replica-page.ts';
import { type Page, expect, test } from './fixtures/test.ts';

/** The host's clock in a program's realm, where rifty keeps the browser's names (ADR-0703): the guest's timers die at the stop. */
const HOST_CLOCK = "globalThis[Symbol.for('rifty.realm.v1')].browserGlobals.scheduler";
interface HostRealm {
  browserGlobals: {
    scheduler: {
      postTask(task: (value?: unknown) => void, options: { delay: number }): Promise<unknown>;
    };
  };
}

// ADR-0697: before the final flush of restart()/stopResident()/dispose() the old Worker's guest dies
// in place, at its first check with no counted call of its own in flight. From the stop it serves what it had open no
// more and prints nothing; past the flush's answer nothing is written, and what the report calls saved
// is on disk.
const root = process.cwd().replaceAll('\\', '/');
const SHIPPED = 'packages/workbench/src/workers/no-coi-toolchain-worker.ts';
/** For what a program does in the wait, which may take longer than its bound. */
const HELD_BOUND = 'tests/no-coi/fixtures/sdk-held-bound-worker.ts';
const PORT = 5197;
const SIDE = 5198;
const EGRESS = 5199;
const BLUEBIRD = 'nocoi-bluebird-3.7.2';
const callers = ['restart', 'stopResident', 'dispose'] as const;
type Caller = (typeof callers)[number];
const call = (caller: Caller) =>
  caller === 'restart' ? "sandbox.restart({ preview: { src: '' } })" : `sandbox.${caller}()`;

/**
 * Opens a required-OPFS sandbox in `namespace` with a resident bin at `/res` whose `cli.js` is
 * `cli`, then runs `body` with `sdk`, `sandbox`, `open` (same options, `extra` merged), `start` (the
 * resident), `read(sandbox, paths)`, `hold(ms)` (from now each native segment write waits `ms` on
 * the host clock: slow storage) and `out` (the sandbox's stdout lines so far).
 */
function inPage<T>(
  page: Page,
  namespace: string,
  cli: string,
  body: string,
  worker = SHIPPED,
): Promise<T> {
  return page.evaluate(
    async ({ root, namespace, cli, body, port, replica, worker }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = (extra: Record<string, unknown> = {}) =>
        sdk.createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace, persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/${worker}`,
          },
          ...extra,
        });
      const sandbox = await open();
      const out: string[] = [];
      let partial = '';
      sandbox.runtime.on((event: { type: string; chunk?: string }) => {
        if (event.type !== 'stdout') return;
        const lines = (partial + event.chunk).split('\n');
        partial = lines.pop() ?? '';
        out.push(...lines);
      });
      const read = async (
        from: { fs: { readFile(path: string, encoding: 'utf8'): Promise<string> } },
        paths: readonly string[],
      ) => {
        const disk: Record<string, string> = {};
        for (const path of paths)
          disk[path] = await from.fs
            .readFile(path, 'utf8')
            .catch((error: { code?: string }) => String(error.code));
        return disk;
      };
      // The OS boundary only: the realm's own code runs as shipped, on the host clock (not the guest's).
      const hold = async (ms: number) => {
        const patched = await sandbox.runtime.eval(
          `${replica}\nobserveNativeReplicaWrites(() => new Promise((r) => globalThis[Symbol.for('rifty.realm.v1')].browserGlobals.scheduler.postTask(r, { delay: ${ms} })));`,
        );
        if (!patched.ok) throw new Error('native boundary patch failed');
      };
      await sandbox.fs.writeFile(
        '/res/node_modules/w/package.json',
        '{"name":"w","type":"commonjs"}',
      );
      await sandbox.fs.writeFile('/res/node_modules/w/cli.js', cli);
      const binPath = '/res/node_modules/.bin/w';
      await sandbox.fs.writeFile(binPath, "#!/usr/bin/env node\nimport('../w/cli.js');\n");
      const start = () => sandbox.toolchain.startBin({ cwd: '/res', binPath, args: [], port });
      try {
        const run = new Function(
          'sdk',
          'sandbox',
          'open',
          'start',
          'read',
          'hold',
          'out',
          `return (async () => {${body}})()`,
        );
        return await run(sdk, sandbox, open, start, read, hold, out);
      } finally {
        void sandbox.dispose();
      }
    },
    { root, namespace, cli, body, port: PORT, replica: nativeReplicaProbeSource, worker },
  ) as Promise<T>;
}

/** Another sandbox of the origin; `client.ask(code)` evals `code` there, returns what it logged. */
const client = (namespace: string) => `
  const client = await open({ storage: { namespace: '${namespace}', persistence: 'required' } });
  const printed = [];
  client.runtime.on((event) => { if (event.type === 'stdout') printed.push(event.chunk); });
  client.ask = async (code) => {
    const from = printed.length;
    const result = await client.runtime.eval(code);
    if (!result.ok) throw new Error(result.error.message);
    return JSON.parse(printed.slice(from).join(''));
  };`;
/** In `inPage`: tells the program on `stopped` once the page hears its ports go, which is the stop. */
const cueAtTheStop = `const cue = new BroadcastChannel('stopped');
    sandbox.runtime.on((event) => { if (event.type === 'ports' && event.ports.length === 0) cue.postMessage('stopped'); });`;
/** Logs `{ fetched, bound }` for `port`, from another realm. */
const probe = (port: number) => `
  let fetched, bound;
  try { fetched = await (await fetch('http://127.0.0.1:${port}/')).text(); } catch { fetched = 'failed'; }
  try {
    await new Promise((resolve, reject) => {
      const server = require('node:http').createServer();
      server.once('error', reject);
      server.listen(${port}, () => server.close(resolve));
    });
    bound = 'bound';
  } catch (error) { bound = error.code; }
  console.log(JSON.stringify({ fetched, bound }));`;

for (const caller of callers)
  test(`${caller}(): another realm's request loop across the stop loses no answered write`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // Each request writes, then answers: an answer the old resident gave is a write it took.
    const cli = `const fs = require('node:fs');
fs.mkdirSync('/res/out', { recursive: true });
const boot = String(Math.random());
require('node:http').createServer((q, s) => {
  const v = new URL(q.url, 'http://x').searchParams.get('v');
  fs.writeFileSync('/res/out/' + v + '.txt', v);
  s.end('served ' + v + ' ' + boot);
}).listen(${PORT});`;
    const observed = await inPage<{ unflushed: boolean; served: number; lost: number[] }>(
      page,
      `kit-stop-loop-${caller}`,
      cli,
      `
      await start();
      ${client(`kit-stop-loop-client-${caller}`)}
      // Until the old resident stops answering (restart: until the relaunched one answers).
      const looping = client.ask(\`
        const served = [];
        let first;
        for (let k = 0, end = Date.now() + 5000; Date.now() < end; k++) {
          let text;
          try { text = await (await fetch('http://127.0.0.1:${PORT}/?v=' + k)).text(); }
          catch { if (served.length > 0) break; else continue; }
          const [, v, boot] = text.split(' ');
          first ??= boot;
          if (boot !== first) break;
          served.push(Number(v));
        }
        console.log(JSON.stringify(served));\`);
      while (!(await sandbox.fs.readFile('/res/out/3.txt', 'utf8').then(() => true, () => false)));
      const report = await ${call(caller)};
      const served = await looping;
      const reader = ${caller === 'dispose' ? 'await open()' : 'sandbox'};
      const disk = await read(reader, served.map((v) => '/res/out/' + v + '.txt'));
      if (reader !== sandbox) void reader.dispose();
      void client.dispose();
      const lost = served.filter((v) => disk['/res/out/' + v + '.txt'] !== String(v));
      return { unflushed: report.unflushedWrites, served: served.length, lost };
      `,
    );
    expect(observed.served).toBeGreaterThan(3);
    // Each write is done before its answer: nothing is in flight to cut.
    expect({ unflushed: observed.unflushed, lost: observed.lost }).toEqual({
      unflushed: false,
      lost: [],
    });
  });

// A writer on the guest's own timer, each turn: what the page saw it write is on disk.
const ticker = `const fs = require('node:fs');
fs.mkdirSync('/res/out', { recursive: true });
const boot = String(Math.random()).slice(2);
let n = 0;
setInterval(() => { fs.writeFileSync('/res/out/tick-' + boot + '.txt', String(++n)); process.stdout.write('T ' + boot + ' ' + n + '\\n'); }, 1);
require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`;
// dispose() is not here: its caller sees no event past the call.
for (const caller of ['restart', 'stopResident'] as const)
  for (const storage of ['fast', 'slow'] as const)
    test(`${caller}(), ${storage} storage: a timer writer loses no write the page saw`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await page.goto('/no-coi-harness.html');
      const observed = await inPage<{ unflushed: boolean; seen: number; persisted: number }>(
        page,
        `kit-stop-ticker-${caller}-${storage}`,
        ticker,
        `
        await start();
        ${storage === 'slow' ? 'await hold(2000);' : ''}
        while (!out.some((line) => line.endsWith(' 50')))
          await new Promise((resolve) => setTimeout(resolve, 10));
        const boot = out[0].split(' ')[1];
        const report = await ${call(caller)};
        const ticks = out.filter((line) => line.split(' ')[1] === boot);
        const seen = Math.max(...ticks.map((line) => Number(line.split(' ')[2])));
        const file = '/res/out/tick-' + boot + '.txt';
        const persisted = Number((await read(sandbox, [file]))[file]);
        return { unflushed: report.unflushedWrites, seen, persisted };
        `,
      );
      expect(observed.unflushed).toBe(false);
      expect(observed.persisted).toBeGreaterThanOrEqual(observed.seen);
    });

for (const caller of callers)
  test(`${caller}(): a continuation that wakes past the death binds, writes and sends nothing`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // `/arm` writes (the flush then waits for it, held) and starts three continuations: a host timer
    // and a digest, never a guest timer, resume each after the stop (an idle Worker takes it at once;
    // a loop of digests would hold the stop's message behind it, measured). No counted call of its own is in flight
    // at the stop: the program dies at the first check (ADR-0697 §2), and the continuations come past it.
    const cli = `const fs = require('node:fs');
const http = require('node:http');
fs.mkdirSync('/res/out', { recursive: true });
const big = new Uint8Array(1 << 24);
const later = () => new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 600 })).then(() => crypto.subtle.digest('SHA-256', big));
http.createServer((q, s) => {
  if (q.url !== '/arm') return s.end('ok');
  fs.writeFileSync('/res/out/armed.txt', 'armed');
  const at = Date.now();
  later().then(() => http.createServer((q2, s2) => s2.end('late')).listen(${SIDE}));
  later().then(() => fs.writeFileSync('/res/out/late.txt', 'late'));
  later().then(() => fetch('http://127.0.0.1:${EGRESS}/late'));
  s.end('armed ' + at);
}).listen(${PORT});`;
    const observed = await inPage<{
      unflushed: boolean;
      calledBeforeWake: boolean;
      duringWait: boolean;
      side: unknown;
      egress: unknown;
      disk: unknown;
    }>(
      page,
      `kit-stop-late-${caller}`,
      cli,
      `
      await start();
      ${client(`kit-stop-late-client-${caller}`)}
      await client.ask(\`globalThis.hits = [];
        require('node:http').createServer((q, s) => { hits.push(q.url); s.end('ok'); }).listen(${EGRESS});
        console.log('null');\`);
      await hold(4000);
      const armed = await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/arm')).text()))");
      const [word, at] = armed.split(' ');
      if (word !== 'armed') throw new Error('not armed');
      const calledBeforeWake = Date.now() < Number(at) + 600;
      let settled = false;
      const waiting = ${call(caller)}.finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const side = await client.ask(\`${probe(SIDE)}\`);
      const egress = await client.ask('console.log(JSON.stringify(hits))');
      const duringWait = !settled;
      const report = await waiting;
      const reader = ${caller === 'dispose' ? 'await open()' : 'sandbox'};
      const disk = await read(reader, ['/res/out/armed.txt', '/res/out/late.txt']);
      if (reader !== sandbox) void reader.dispose();
      void client.dispose();
      return { unflushed: report.unflushedWrites, calledBeforeWake, duringWait, side, egress, disk };
      `,
    );
    expect(observed).toEqual({
      unflushed: false,
      calledBeforeWake: true,
      duringWait: true,
      side: { fetched: 'failed', bound: 'bound' },
      egress: [],
      disk: { '/res/out/armed.txt': 'armed', '/res/out/late.txt': 'ENOENT' },
    });
  });

for (const caller of callers)
  test(`${caller}(): the dead program's open connections end at the stop, both ways`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // As a killed process's sockets do: a request it accepted and had not answered, a body it had
    // half sent and its own upload to another realm end in the wait, not at terminate.
    const cli = `const fs = require('node:fs');
const http = require('node:http');
fs.mkdirSync('/res/out', { recursive: true });
http.createServer((q, s) => {
  if (q.url === '/head') return process.stdout.write('got head\\n');
  if (q.url === '/half') return s.writeHead(200).write('part');
  fs.writeFileSync('/res/out/armed.txt', 'armed');
  http.request({ port: ${EGRESS}, method: 'POST', path: '/up' }).on('error', () => {}).write('part');
  s.end('armed');
}).listen(${PORT});`;
    const observed = await inPage<{ unflushed: boolean; duringWait: boolean; ends: unknown }>(
      page,
      `kit-stop-ends-${caller}`,
      cli,
      `
      await start();
      ${client(`kit-stop-ends-client-${caller}`)}
      await client.ask(\`const ends = (globalThis.ends = { head: 'open', half: 'open', up: 'none' });
        await new Promise((resolve) => require('node:http').createServer((q) => {
          ends.up = 'open';
          q.resume().on('close', () => { ends.up = q.complete ? 'complete' : 'ended'; });
        }).listen(${EGRESS}, resolve));
        fetch('http://127.0.0.1:${PORT}/head').then(() => { ends.head = 'answered'; }, () => { ends.head = 'failed'; });
        fetch('http://127.0.0.1:${PORT}/half').then((res) => { ends.half = 'head'; return res.text(); })
          .then(() => { ends.half = 'read'; }, () => { ends.half = 'failed'; });
        console.log('null');\`);
      const state = () => client.ask('console.log(JSON.stringify(ends))');
      const until = async (what, ready) => {
        for (const end = Date.now() + 20000; !(await ready()); await new Promise((resolve) => setTimeout(resolve, 20)))
          if (Date.now() > end) throw new Error('never ' + what + ': ' + JSON.stringify(await state()));
      };
      await until('accepted', async () => out.includes('got head') && (await state()).half === 'head');
      await hold(4000);
      if ((await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/arm')).text()))")) !== 'armed')
        throw new Error('not armed');
      await until('uploading', async () => (await state()).up === 'open');
      let settled = false;
      const waiting = ${call(caller)}.finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const ends = await state();
      const duringWait = !settled;
      const report = await waiting;
      void client.dispose();
      return { unflushed: report.unflushedWrites, duringWait, ends };
      `,
    );
    expect(observed).toEqual({
      unflushed: false,
      duringWait: true,
      ends: { head: 'failed', half: 'failed', up: 'ended' },
    });
  });

for (const caller of callers)
  test(`${caller}(): a server alone in the dead program, a page busy past the stop: its write is flushed`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // At the stop its port goes, nothing holds its loop: its end must not close the Worker before
    // the page's flush, which a busy page sends late.
    const cli = `require('node:http').createServer((q, s) => {
  require('node:fs').writeFileSync('/res/hit.txt', q.url);
  s.end('ok');
}).listen(${PORT});`;
    const observed = await inPage<{ unflushed: boolean; disk: unknown }>(
      page,
      `kit-stop-alone-${caller}`,
      cli,
      `
      const { previewUrl } = await start();
      if ((await (await fetch(previewUrl + 'hit')).text()) !== 'ok') throw new Error('not served');
      const waiting = ${call(caller)};
      for (const end = performance.now() + 300; performance.now() < end; );
      const report = await waiting;
      const reader = ${caller === 'dispose' ? 'await open()' : 'sandbox'};
      const disk = await read(reader, ['/res/hit.txt']);
      if (reader !== sandbox) void reader.dispose();
      return { unflushed: report.unflushedWrites, disk };
      `,
    );
    expect(observed).toEqual({ unflushed: false, disk: { '/res/hit.txt': '/hit' } });
  });

for (const caller of callers)
  test(`${caller}(): what the program began before the stop reaches no child and leaves nothing past it`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // `/arm` sends its child a message and a request outside, then a host timer resumes after the
    // stop: one more message, and the body of a second request it began before the stop.
    const cli = `const fs = require('node:fs');
const http = require('node:http');
fs.mkdirSync('/res/out', { recursive: true });
const later = () => new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 600 }));
const kid = require('node:child_process').fork('/res/kid.js');
http.createServer((q, s) => {
  if (q.url !== '/arm') return s.end('ok');
  fs.writeFileSync('/res/out/armed.txt', 'armed');
  kid.send('early');
  fetch('https://leak.test/early').catch(() => {});
  const body = new ReadableStream({ async pull(c) { await later(); c.enqueue(new TextEncoder().encode('late')); c.close(); } });
  fetch('https://leak.test/late', { method: 'POST', duplex: 'half', body }).catch(() => {});
  later().then(() => kid.send('late'));
  s.end('armed ' + Date.now());
}).listen(${PORT});`;
    const outside: string[] = [];
    await page.context().route('https://leak.test/**', (route) => {
      outside.push(new URL(route.request().url()).pathname);
      return route.abort();
    });
    const observed = await inPage<{
      unflushed: boolean;
      calledBeforeWake: boolean;
      duringWait: boolean;
      kid: unknown;
    }>(
      page,
      `kit-stop-begun-${caller}`,
      cli,
      `
      await sandbox.fs.writeFile('/res/kid.js', "const got = []; process.on('message', (m) => got.push(m)); require('node:http').createServer((q, s) => s.end(JSON.stringify(got))).listen(${SIDE}, () => console.log('KID'));");
      await start();
      ${client(`kit-stop-begun-client-${caller}`)}
      for (const end = Date.now() + 20000; !out.includes('KID'); await new Promise((resolve) => setTimeout(resolve, 20)))
        if (Date.now() > end) throw new Error('no child');
      await hold(4000);
      const armed = await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/arm')).text()))");
      const [word, at] = armed.split(' ');
      if (word !== 'armed') throw new Error('not armed');
      const calledBeforeWake = Date.now() < Number(at) + 600;
      let settled = false;
      const waiting = ${call(caller)}.finally(() => { settled = true; });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const kid = await client.ask("console.log(await (await fetch('http://127.0.0.1:${SIDE}/')).text())");
      const duringWait = !settled;
      const report = await waiting;
      void client.dispose();
      return { unflushed: report.unflushedWrites, calledBeforeWake, duringWait, kid };
      `,
    );
    expect({ ...observed, outside }).toEqual({
      unflushed: false,
      calledBeforeWake: true,
      duringWait: true,
      kid: ['early'],
      outside: ['/early'],
    });
  });

for (const caller of callers)
  test(`${caller}(): the writes a program began before the call land whole, the report true to the disk`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // Fast storage. `/all` begins, answers, and its writes go on: a stream, a pipeline, a FileHandle,
    // writeFile after writeFile, one writeFile; the page calls as the answer comes.
    const cli = `const fs = require('node:fs');
const { pipeline } = require('node:stream/promises');
const { Readable } = require('node:stream');
const line = 'x'.repeat(199) + '\\n';
fs.mkdirSync('/res/out/files', { recursive: true });
require('node:http').createServer((q, s) => {
  if (q.url !== '/all') return s.end('ok');
  const ws = fs.createWriteStream('/res/out/stream.txt');
  for (let i = 0; i < 2000; i++) ws.write(line);
  ws.end();
  pipeline(Readable.from(Array.from({ length: 2000 }, () => line)), fs.createWriteStream('/res/out/pipeline.txt')).catch(() => {});
  (async () => {
    const handle = await fs.promises.open('/res/out/handle.txt', 'w');
    for (let i = 0; i < 200; i++) await handle.write(line);
    await handle.close();
  })().catch(() => {});
  (async () => {
    for (let i = 0; i < 200; i++) await fs.promises.writeFile('/res/out/files/' + i + '.txt', String(i));
  })().catch(() => {});
  fs.writeFile('/res/out/one.txt', line.repeat(500), () => {});
  s.end('begun');
}).listen(${PORT});`;
    const observed = await inPage<unknown>(
      page,
      `kit-stop-chains-${caller}`,
      cli,
      `
      await start();
      ${client(`kit-stop-chains-client-${caller}`)}
      const begun = await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/all')).text()))");
      if (begun !== 'begun') throw new Error('not begun');
      const report = await ${call(caller)};
      void client.dispose();
      if ('${caller}' !== 'dispose') await sandbox.dispose();
      // What the report said saved, after the namespace is opened again.
      const again = await open();
      const size = (path) => again.fs.readFile(path, 'utf8').then((text) => text.length, (error) => String(error.code));
      const disk = {
        stream: await size('/res/out/stream.txt'),
        pipeline: await size('/res/out/pipeline.txt'),
        handle: await size('/res/out/handle.txt'),
        files: (await again.fs.readdir('/res/out/files')).length,
        one: await size('/res/out/one.txt'),
      };
      await again.dispose();
      return { unflushed: report.unflushedWrites, disk };
      `,
    );
    expect(observed).toEqual({
      unflushed: false,
      disk: { stream: 400000, pipeline: 400000, handle: 40000, files: 200, one: 100000 },
    });
  });

/** A resident at rest, of each kind whose waiting is no counted call: its stop does not wait for it. */
const RESTING = {
  'stdin listener': "process.stdin.on('data', () => {});",
  'fs.watch on the project': "fs.watch('/res', { recursive: true }, () => {});",
  'stat poll on a timer': "setInterval(() => fs.stat('/res/node_modules/w/cli.js', () => {}), 10);",
  'logger on setInterval':
    "setInterval(() => fs.appendFile('/res/log.txt', 'line\\n', () => {}), 20);",
} as const;

for (const [kind, rest] of Object.entries(RESTING))
  test(`stopResident(): a resident at rest (${kind}) is stopped without waiting on it`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // A wait counted as a call in flight would hold the program to its 1 s bound: `true`.
    const cli = `const fs = require('node:fs');
${rest}
require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT}, () => console.log('UP'));`;
    const observed = await inPage<{ unflushed: boolean; ms: number }>(
      page,
      `kit-stop-rest-${Object.keys(RESTING).indexOf(kind)}`,
      cli,
      `
      await start();
      for (const end = Date.now() + 20000; !out.includes('UP'); await new Promise((resolve) => setTimeout(resolve, 20)))
        if (Date.now() > end) throw new Error('not up');
      // Its rest goes on a while: polls and log lines come and go.
      await new Promise((resolve) => scheduler.postTask(resolve, { delay: 300 }));
      const called = performance.now();
      const report = await sandbox.stopResident();
      return { unflushed: report.unflushedWrites, ms: performance.now() - called };
      `,
    );
    console.log(`stopResident at rest (${kind}): ${observed.ms.toFixed(0)} ms`);
    expect(observed.unflushed).toBe(false);
  });

test('stopResident(): a program that writes without a pause is ended at its bound, then true', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // Each write's callback asks the next: never a turn with no write in flight. The bound ends it where it
  // stands (to the ms, manual clock: unit `no-coi-owner-stop.fault.test.ts`), then the flush.
  const cli = `const fs = require('node:fs');
let n = 0;
let done = 0;
require('node:http').createServer((q, s) => {
  if (q.url !== '/go') return s.end('ok');
  (function write() {
    const m = ++n;
    fs.writeFile('/res/n.txt', String(m), () => { done = m; write(); });
  })();
  setInterval(() => console.log('N ' + done), 50);
  // The last write that called back, told another realm: its sends go on in the wait, as on main's flush.
  setInterval(() => fetch('http://127.0.0.1:${EGRESS}/' + done).catch(() => {}), 50);
  s.end('going');
}).listen(${PORT});`;
  const observed = await inPage<{
    report: unknown;
    ms: number;
    closedFor: number;
    side: unknown;
    printed: number;
    inWait: string[];
    lastSeen: number;
    told: number;
    disk: string;
    later: string;
  }>(
    page,
    'kit-stop-nonstop',
    cli,
    `
    await start();
    ${client('kit-stop-nonstop-client')}
    await client.ask("globalThis.told = 0; await new Promise((r) => require('node:http').createServer((q, s) => { told = Math.max(told, Number(q.url.slice(1)) || 0); s.end(); }).listen(${EGRESS}, r)); console.log(1)");
    if ((await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/go')).text()))")) !== 'going')
      throw new Error('not going');
    while (!out.some((line) => line.startsWith('N '))) await new Promise((resolve) => setTimeout(resolve, 10));
    const events = [];
    sandbox.runtime.on((event) => { if (event.type !== 'stdout') events.push(event.type === 'ports' ? 'ports ' + event.ports.length : event.type); });
    const called = performance.now();
    const waiting = sandbox.stopResident();
    const settled = waiting.then(() => performance.now());
    const heard = waiting.then(() => events.slice(0, events.indexOf('exit')));
    // Its inputs and outputs close at the stop, though it runs on to the bound.
    while (!events.includes('ports 0')) await new Promise((resolve) => setTimeout(resolve, 5));
    const stopped = out.length;
    const closedAt = performance.now();
    const side = await client.ask(\`${probe(PORT)}\`);
    const report = await waiting;
    const ms = (await settled) - called;
    const closedFor = (await settled) - closedAt;
    const inWait = await heard;
    const told = await client.ask('console.log(told)');
    void client.dispose();
    const lastSeen = Number(out.filter((line) => line.startsWith('N ')).at(-1).slice(2));
    await sandbox.dispose();
    const again = await open();
    const disk = await again.fs.readFile('/res/n.txt', 'utf8');
    await new Promise((resolve) => setTimeout(resolve, 500));
    const later = await again.fs.readFile('/res/n.txt', 'utf8');
    await again.dispose();
    return { report, ms, closedFor, side, printed: out.slice(stopped).length, inWait, lastSeen, told, disk, later };
    `,
  );
  console.log(`without a pause: ${JSON.stringify(observed)}`);
  expect(observed).toMatchObject({
    report: { unflushedWrites: true, resident: null },
    side: { fetched: 'failed', bound: 'bound' },
    printed: 0,
    // Nothing but its ports' end tells of the wait.
    inWait: ['ports 0'],
  });
  expect(observed.ms).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS);
  // The files' total bound is not what ended it.
  expect(observed.ms).toBeLessThan(RESTART_FLUSH_TIMEOUT_MS / 2);
  // Closed at the stop, not at its death a bound later.
  expect(observed.closedFor).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS / 2);
  // Every write that called back before the bound is in, as far as it was told; nothing lands past the flush.
  expect(Number(observed.disk)).toBeGreaterThanOrEqual(Math.max(observed.lastSeen, observed.told));
  expect(observed.later).toBe(observed.disk);
});

// What the 1 s bound counts, each kind alone: the README's one list ("What counts"). A write may follow any
// read or compression (a copy, a pipeline through gzip): one in flight at the bound is a chain cut there.
for (const [kind, loop, counts] of [
  ['an fs read', "(function next() { fs.stat('/res/node_modules/w/cli.js', next); })();", true],
  ['an fs write', "(function next() { fs.writeFile('/res/n.txt', 'n', next); })();", true],
  ['an async zlib call', "(function next() { require('node:zlib').gzip('text', next); })();", true],
  // The binding the package loads (ADR-0730).
  [
    'a call to @parcel/watcher',
    "(function next() { require('@parcel/watcher-rifty-wasm32').writeSnapshot('/res', '/tmp/snapshot', {}).then(next); })();",
    true,
  ],
  // Answered, it would go on to calls that count.
  [
    'a read of stdin',
    "fs.read(0, Buffer.alloc(1), 0, 1, null, function next() { fs.stat('/res', next); });",
    false,
  ],
  [
    "a transferred stream's port",
    `const { port1, port2 } = new MessageChannel();
port1.on('message', (stream) => stream.getReader().read());
const idle = new ReadableStream();
port2.postMessage(idle, [idle]);`,
    false,
  ],
] as const)
  test(`stopResident(): what the bound counts: ${kind} ${counts ? 'without a pause is, ended there and reported' : 'held open is not'}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const observed = await inPage<{ report: unknown; ms: number; closedFor: number }>(
      page,
      `kit-stop-counts-${kind.replace(/\W+/g, '-')}`,
      `const fs = require('node:fs');
${loop}
require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`,
      `
      await start();
      let closedAt = Infinity;
      sandbox.runtime.on((event) => { if (event.type === 'ports' && event.ports.length === 0) closedAt = Math.min(closedAt, performance.now()); });
      const called = performance.now();
      const report = await sandbox.stopResident();
      const settled = performance.now();
      return { report, ms: settled - called, closedFor: settled - closedAt };
      `,
    );
    // One not counted ends at the first check: `true` would be the bound's.
    expect(observed.report).toEqual({ unflushedWrites: counts, resident: null });
    if (!counts) return;
    expect(observed.ms).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS);
    expect(observed.ms).toBeLessThan(RESTART_FLUSH_TIMEOUT_MS / 2);
    // Its stop was taken, and it ran on to its bound: no stop left unanswered.
    expect(observed.closedFor).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS / 2);
  });

// Its second stop comes with the program still writing, and cuts nothing. Not held here: that a second stop changes
// no first death (units `no-coi-owner-stop`, `runtime-worker-last-flush`), that the disposal hears an answer given to
// the restart (`ended`: unit `sandbox-restart`; here the Worker answers both flushes).
// The finite chain ends by its own event, also with its bound never coming, and on the real clock well within it;
// an endless one has no end but its bound.
// Still at it when it hears of the stop, then 300 files more: at it too when the second stop comes.
const chainPastTheStop = `let stopped = false;
  new BroadcastChannel('stopped').onmessage = () => { stopped = true; };
  (async () => {
    while (!stopped) await fs.promises.writeFile('/res/out/n.txt', 'n');
    for (let i = 0; i < 300; i++) await fs.promises.writeFile('/res/out/' + i + '.txt', String(i));
  })();`;
for (const [kind, go, files, unflushedWrites, worker] of [
  ['its chain of writes lands whole', chainPastTheStop, 301, false, SHIPPED],
  [
    'its chain of writes lands whole, its bound never coming',
    chainPastTheStop,
    301,
    false,
    HELD_BOUND,
  ],
  [
    'a program ended at its bound is reported',
    "(function next() { fs.writeFile('/res/out/n.txt', 'n', next); })();",
    1,
    true,
    SHIPPED,
  ],
] as const)
  test(`dispose() over a restart() that waits for its flush: ${kind}`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const namespace = `kit-stop-twice-${files}-${worker === SHIPPED ? 'shipped' : 'held'}`;
    const { ms, ...observed } = await inPage<{ ms: number }>(
      page,
      namespace,
      `const fs = require('node:fs');
fs.mkdirSync('/res/out', { recursive: true });
require('node:http').createServer((q, s) => {
  if (q.url !== '/go') return s.end('ok');
  ${go}
  s.end('going');
}).listen(${PORT});`,
      `
      await start();
      ${client(`${namespace}-client`)}
      await hold(2000);
      if ((await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/go')).text()))")) !== 'going')
        throw new Error('not going');
      ${cueAtTheStop}
      const stopped = new Promise((resolve) => sandbox.runtime.on((event) => { if (event.type === 'ports' && event.ports.length === 0) resolve(); }));
      let restarted = 'waits';
      const restarting = sandbox.restart({ preview: { src: '' } }).then(() => 'restarted', (error) => error.message).then((end) => (restarted = end));
      await stopped;
      const before = restarted;
      const called = performance.now();
      const report = await sandbox.dispose();
      const ms = performance.now() - called;
      const cut = await restarting;
      void client.dispose();
      const again = await open();
      const files = (await again.fs.readdir('/res/out')).length;
      await again.dispose();
      return { ms, before, cut, report, files };
      `,
      worker,
    );
    expect(observed).toEqual({
      before: 'waits',
      cut: 'Sandbox was disposed during restart',
      report: { unflushedWrites },
      files,
    });
    // Answered, not let go at the files' total bound.
    expect(ms).toBeLessThan(RESTART_FLUSH_TIMEOUT_MS / 2);
  });

test('stopResident(): a chain longer than its bound, slow storage, is cut there, and reported', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // A finite chain with far more than a second of calls left; what it wrote waits 2 s a segment on the disk.
  const cli = `const fs = require('node:fs');
require('node:http').createServer((q, s) => {
  if (q.url !== '/go') return s.end('ok');
  (async () => {
    for (let i = 1; i <= 2_000_000; i++) {
      await fs.promises.writeFile('/res/n.txt', String(i));
      if (i === 100) s.end('begun');
    }
    await fs.promises.writeFile('/res/whole.txt', 'whole');
  })().catch(() => {});
}).listen(${PORT});`;
  const observed = await inPage<{ report: unknown; ms: number; disk: Record<string, string> }>(
    page,
    'kit-stop-slow-chain',
    cli,
    `
    await start();
    ${client('kit-stop-slow-chain-client')}
    await hold(2000);
    if ((await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/go')).text()))")) !== 'begun')
      throw new Error('not begun');
    const called = performance.now();
    const report = await sandbox.stopResident();
    const ms = performance.now() - called;
    void client.dispose();
    await sandbox.dispose();
    const again = await open();
    const disk = await read(again, ['/res/n.txt', '/res/whole.txt']);
    await again.dispose();
    return { report, ms, disk };
    `,
  );
  console.log(`a chain longer than its bound: ${JSON.stringify(observed)}`);
  expect(observed.report).toEqual({ unflushedWrites: true, resident: null });
  expect(observed.ms).toBeGreaterThanOrEqual(RESTART_LIVENESS_TIMEOUT_MS);
  expect(observed.ms).toBeLessThan(RESTART_FLUSH_TIMEOUT_MS / 2);
  // What it had written by then is saved, the rest was never written.
  expect(Number(observed.disk['/res/n.txt'])).toBeGreaterThanOrEqual(100);
  expect(observed.disk['/res/whole.txt']).toBe('ENOENT');
});

/** A forked child that keeps what its parent's end looks like, served on SIDE; it prints `KID`. */
const KEEPING_KID = `const got = { heard: [], input: '', inputEnded: false };
process.on('message', (m) => got.heard.push(m));
process.stdin.on('data', (d) => { got.input += d; });
process.stdin.on('end', () => { got.inputEnded = true; });
process.on('error', (e) => { got.error = e.code; });
const back = setInterval(() => process.connected && process.send('back'), 50);
process.on('disconnect', () => {
  got.heard.push('disconnect');
  got.connected = process.connected;
  clearInterval(back);
  process.send('after', (e) => { got.sendCallback = e?.code; });
  process.send('after');
});
require('node:http').createServer((q, s) => s.end(JSON.stringify(got))).listen(${SIDE}, () => console.log('KID'));`;
/**
 * Node 24.16.0, its parent SIGKILLed past `send('early')` and `stdin.write('early')`
 * (`fork(kid, { stdio: ['pipe', 'inherit', 'inherit', 'ipc'] })`): that message, then one
 * 'disconnect'; `connected` false, `send` ERR_IPC_CHANNEL_CLOSED (to the callback; 'error' without
 * one); its input ends; it lives on.
 */
const KILLED_PARENT_KID = {
  heard: ['early', 'disconnect'],
  input: 'early',
  inputEnded: true,
  connected: false,
  sendCallback: 'ERR_IPC_CHANNEL_CLOSED',
  error: 'ERR_IPC_CHANNEL_CLOSED',
};

test("stopResident(): its child hears the dead parent's end as a killed parent's, whatever the dead program does", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // The child is read at the stop and again past 1.5 s after `/arm`, when the dead program has tried
  // its handle's whole IPC surface; its listener keeps what the child still sends it.
  const cli = `const later = () => new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 1500 }));
const heard = (globalThis.heard = []);
const kid = require('node:child_process').fork('/res/kid.js', { stdio: ['pipe', 'inherit', 'inherit', 'ipc'] });
kid.on('message', (m) => heard.push(m));
kid.on('error', () => {});
require('node:http').createServer((q, s) => {
  if (q.url !== '/arm') return s.end('ok');
  // A write the flush waits on (\`hold\`): the dead realm runs on meanwhile.
  require('node:fs').writeFileSync('/res/armed.txt', 'armed');
  kid.send('early');
  kid.stdin.write('early');
  later().then(() => {
    const tried = {};
    for (const [name, verb] of Object.entries({
      connected: () => kid.connected,
      send: () => kid.send('late'),
      disconnect: () => kid.disconnect(),
      kill: () => kid.kill(),
      'stdin.write': () => kid.stdin.write('late'),
      'stdin.end': () => kid.stdin.end(),
      unref: () => kid.unref(),
      ref: () => kid.ref(),
    }))
      try { tried[name] = String(verb()); } catch (error) { tried[name] = error?.code ?? String(error); }
    globalThis.heardAtTry = heard.length;
    globalThis.tried = tried;
  });
  s.end('armed ' + Date.now());
}).listen(${PORT});`;
  await page.evaluate(
    async ({ root, cli, kid, port, side, hold }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = (namespace: string) =>
        sdk.createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace, persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
      const sandbox = await open('kit-stop-ipc');
      const client = await open('kit-stop-ipc-client');
      const printed: string[] = [];
      sandbox.runtime.on((event: { type: string; chunk?: string }) => {
        if (event.type === 'stdout') printed.push(event.chunk ?? '');
      });
      await sandbox.fs.writeFile('/res/kid.js', kid);
      await sandbox.fs.writeFile('/res/node_modules/w/cli.js', cli);
      await sandbox.fs.writeFile(
        '/res/node_modules/.bin/w',
        "#!/usr/bin/env node\nimport('../w/cli.js');\n",
      );
      await sandbox.toolchain.startBin({
        cwd: '/res',
        binPath: '/res/node_modules/.bin/w',
        args: [],
        port,
      });
      for (
        const end = Date.now() + 20000;
        !printed.join('').includes('KID');
        await new Promise((resolve) => setTimeout(resolve, 20))
      )
        if (Date.now() > end) throw new Error('no child');
      if (!(await sandbox.runtime.eval(hold)).ok) throw new Error('native boundary patch failed');
      const told: string[] = [];
      client.runtime.on((event: { type: string; chunk?: string }) => {
        if (event.type === 'stdout') told.push(event.chunk ?? '');
      });
      if (
        !(
          await client.runtime.eval(
            `console.log(await (await fetch('http://127.0.0.1:${port}/arm')).text())`,
          )
        ).ok
      )
        throw new Error('not armed');
      const at = Number(told.join('').split(' ')[1]);
      const waiting = sandbox.stopResident();
      const kept = {
        sandbox,
        client,
        told,
        waiting,
        settled: false,
        atStop: undefined as unknown,
        readBeforeTry: false,
      };
      void waiting.finally(() => {
        kept.settled = true;
      });
      // The child as the stop leaves it: read until it has heard the end, short of the dead
      // program's try.
      // Its input's end and the IPC's come on two channels, in either order (Node's two fds too).
      let atStop: { heard: string[]; inputEnded: boolean };
      do {
        const from = told.length;
        await client.runtime.eval(
          `console.log(await (await fetch('http://127.0.0.1:${side}/')).text())`,
        );
        atStop = JSON.parse(told.slice(from).join(''));
      } while (
        !(atStop.heard.includes('disconnect') && atStop.inputEnded) &&
        Date.now() < at + 1200
      );
      kept.atStop = atStop;
      kept.readBeforeTry = Date.now() < at + 1500;
      Object.assign(globalThis, { kept });
    },
    {
      root,
      cli,
      kid: KEEPING_KID,
      port: PORT,
      side: SIDE,
      hold: `${nativeReplicaProbeSource}\nobserveNativeReplicaWrites(() => new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 4000 })));`,
    },
  );
  const old = await (async () => {
    for (const worker of page.workers())
      if (await worker.evaluate(() => 'heard' in globalThis).catch(() => false)) return worker;
    throw new Error('the old Worker is gone');
  })();
  // What the dead program tried, and what its listener heard 500 ms past that.
  const parent = await old.evaluate(async () => {
    const realm = globalThis as unknown as {
      tried?: unknown;
      heard: unknown[];
      heardAtTry: number;
    };
    while (realm.tried === undefined)
      await new Promise((r) =>
        (
          Reflect.get(globalThis, Symbol.for('rifty.realm.v1')) as HostRealm
        ).browserGlobals.scheduler.postTask(r, { delay: 20 }),
      );
    await new Promise((r) =>
      (
        Reflect.get(globalThis, Symbol.for('rifty.realm.v1')) as HostRealm
      ).browserGlobals.scheduler.postTask(r, { delay: 500 }),
    );
    return { tried: realm.tried, heardPastTry: realm.heard.length - realm.heardAtTry };
  });
  const after = await page.evaluate(async (side) => {
    const { kept } = globalThis as unknown as {
      kept: {
        sandbox: { dispose(): Promise<unknown> };
        client: {
          dispose(): Promise<unknown>;
          runtime: { eval(code: string): Promise<{ ok: boolean }> };
        };
        told: string[];
        waiting: Promise<{ unflushedWrites: boolean }>;
        settled: boolean;
        atStop: unknown;
        readBeforeTry: boolean;
      };
    };
    const from = kept.told.length;
    await kept.client.runtime.eval(
      `console.log(await (await fetch('http://127.0.0.1:${side}/')).text())`,
    );
    const kid = JSON.parse(kept.told.slice(from).join(''));
    const inWait = !kept.settled;
    const report = await kept.waiting;
    void kept.client.dispose();
    void kept.sandbox.dispose();
    const { atStop, readBeforeTry } = kept;
    return { unflushed: report.unflushedWrites, readBeforeTry, inWait, atStop, kid };
  }, SIDE);
  expect({ ...parent, ...after }).toEqual({
    tried: {
      connected: 'false',
      send: 'false',
      disconnect: 'undefined',
      kill: 'RIFTY_PROCESS_EXIT',
      'stdin.write': 'false',
      'stdin.end': '[object Object]',
      unref: 'undefined',
      ref: 'undefined',
    },
    heardPastTry: 0,
    unflushed: false,
    readBeforeTry: true,
    inWait: true,
    atStop: KILLED_PARENT_KID,
    kid: KILLED_PARENT_KID,
  });
});

test('stopResident(): past the death every way out of the dead program goes nowhere', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // The ways of `terminal-signals/wakes.cjs`, tried 800 ms after the stop, past the death: no counted call of its own is
  // in flight at the stop, so the program dies at the first check. What each did is kept where
  // only this test reads it (the realm's globals, by the browser's own debugger).
  const cli = `const fs = require('node:fs');
const http = require('node:http');
const { spawn, spawnSync, exec, execSync, fork } = require('node:child_process');
const { Worker } = require('node:worker_threads');
const seen = (globalThis.seen = {});
const heard = [];
for (const event of ['exit', 'beforeExit']) process.on(event, () => heard.push(event));
// Each way out, tried by the dead program; one that neither throws nor settles within 1 s is \`pending\`.
const tried = async ([name, way]) => {
  try {
    const value = await Promise.race([
      Promise.resolve().then(way),
      new Promise((r) => ${HOST_CLOCK}.postTask(() => r(tried), { delay: 1000 })),
    ]);
    seen[name] = value === tried ? 'pending' : 'done';
  } catch (error) {
    seen[name] = typeof error?.code === 'string' ? error.code : error?.name + ': ' + error?.message;
  }
};
const called = (start) => new Promise((resolve, reject) => start((error) => (error ? reject(error) : resolve())));
const ran = (child) => new Promise((resolve, reject) => child.on('error', reject).on('exit', resolve));
const leaf = '/res/leaf.js';
let fd, stream, channel, sqlite;
http.createServer((q, s) => {
  if (q.url !== '/arm') return s.end('ok');
  fs.writeFileSync(leaf, "require('node:fs').writeFileSync('/res/leak.txt', 'leaf')");
  fd = fs.openSync('/res/fd.txt', 'w');
  stream = fs.createWriteStream('/res/stream.txt');
  channel = new BroadcastChannel('leak');
  try { sqlite = require('node:sqlite'); } catch (error) { sqlite = error; }
  new Promise((r) => stream.once('open', r)).then(() => s.end('armed'));
  new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 800 })).then(async () => {
    await Promise.all(Object.entries({
      'fs sync': () => fs.appendFileSync('/res/leak.txt', 'sync'),
      'fs callback': () => called((cb) => fs.appendFile('/res/leak.txt', 'callback', cb)),
      'fs promise': () => fs.promises.appendFile('/res/leak.txt', 'promise'),
      fd: () => fs.writeSync(fd, 'fd'),
      stream: () => called((cb) => stream.write('stream', cb)),
      // no-COI has no node:sqlite alive either (compat modules.md): its require's error, kept.
      sqlite: () => { if (sqlite instanceof Error) throw sqlite; new sqlite.DatabaseSync('/res/leak.db').exec('CREATE TABLE t(v)'); },
      'console.log': () => console.log('LEAK log'),
      'console.error': () => console.error('LEAK error'),
      stderr: () => process.stderr.write('LEAK stderr\\n'),
      'fd 1': () => fs.writeSync(1, 'LEAK fd 1\\n'),
      spawn: () => ran(spawn(process.execPath, [leaf])),
      spawnSync: () => { const { error } = spawnSync(process.execPath, [leaf]); if (error) throw error; },
      execSync: () => execSync(\`node \${leaf}\`),
      exec: () => called((cb) => exec(\`node \${leaf}\`, cb)),
      fork: () => ran(fork(leaf)),
      Worker: () => ran(new Worker(leaf)),
      'signal listener': () => process.on('SIGINT', () => console.log('LEAK signal')),
      listen: () => http.createServer().listen(${SIDE}),
      'http.get': () => new Promise((resolve, reject) => http.get({ port: ${EGRESS}, path: '/http.get' }, resolve).on('error', reject)),
      'fetch loopback': () => fetch('http://127.0.0.1:${EGRESS}/fetch'),
      'fetch outside': () => fetch('https://leak.test/fetch'),
      WebSocket: () => new WebSocket('ws://127.0.0.1:${EGRESS}/ws'),
      'BroadcastChannel new': () => new BroadcastChannel('leak').postMessage('leak'),
      'BroadcastChannel open': () => channel.postMessage('leak'),
    }).map(tried));
    // The stop's death is a killed process's: no listener hears it. The browser's names stay hidden past it.
    seen.heard = heard.join();
    seen.names = [typeof postMessage, typeof XMLHttpRequest, typeof indexedDB, typeof self].join();
    // Its own end, last.
    for (const way of Object.entries({
      exit: () => process.exit(7),
      reallyExit: () => process.reallyExit(7),
      'kill self': () => process.kill(process.pid, 'SIGKILL'),
      abort: () => process.abort(),
    }))
      await tried(way);
    globalThis.over = true;
  });
}).listen(${PORT});`;
  const outside: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().includes('leak.test')) outside.push(request.url());
  });
  await page.evaluate(
    async ({ root, cli, port, egress, hold }) => {
      const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const open = (namespace: string) =>
        sdk.createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace, persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
      const sandbox = await open('kit-stop-ways');
      const client = await open('kit-stop-ways-client');
      const printed: string[] = [];
      sandbox.runtime.on((event: { type: string; chunk?: string }) => {
        if (event.type === 'stdout' || event.type === 'stderr') printed.push(event.chunk ?? '');
      });
      await sandbox.fs.writeFile('/res/node_modules/w/cli.js', cli);
      await sandbox.fs.writeFile(
        '/res/node_modules/.bin/w',
        "#!/usr/bin/env node\nimport('../w/cli.js');\n",
      );
      await sandbox.toolchain.startBin({
        cwd: '/res',
        binPath: '/res/node_modules/.bin/w',
        args: [],
        port,
      });
      const listening = await client.runtime.eval(`globalThis.hits = [];
        require('node:http')
          .createServer((q, s) => { hits.push(q.url); s.end('ok'); })
          .on('upgrade', (q, socket) => { hits.push(q.url); socket.destroy(); })
          .listen(${egress});`);
      if (!listening.ok) throw new Error('no egress server');
      if (!(await sandbox.runtime.eval(hold)).ok) throw new Error('native boundary patch failed');
      if (!(await client.runtime.eval(`await fetch('http://127.0.0.1:${port}/arm')`)).ok)
        throw new Error('not armed');
      const waiting = sandbox.stopResident();
      const kept = { sandbox, client, printed, waiting, settled: false };
      void waiting.finally(() => {
        kept.settled = true;
      });
      Object.assign(globalThis, { kept });
    },
    {
      root,
      cli,
      port: PORT,
      egress: EGRESS,
      hold: `${nativeReplicaProbeSource}\nobserveNativeReplicaWrites(() => new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 2500 })));`,
    },
  );
  const old = async () => {
    for (const worker of page.workers())
      if (await worker.evaluate(() => 'seen' in globalThis).catch(() => false)) return worker;
    throw new Error('the old Worker is gone');
  };
  const seen = await (await old()).evaluate(async () => {
    while (!('over' in globalThis))
      await new Promise((r) =>
        (
          Reflect.get(globalThis, Symbol.for('rifty.realm.v1')) as HostRealm
        ).browserGlobals.scheduler.postTask(r, { delay: 20 }),
      );
    return (globalThis as unknown as { seen: Record<string, string> }).seen;
  });
  const after = await page.evaluate(
    async ({ egress, side }) => {
      const { kept } = globalThis as unknown as {
        kept: {
          sandbox: {
            dispose(): Promise<unknown>;
            fs: { readFile(path: string, encoding: 'utf8'): Promise<string> };
          };
          client: {
            dispose(): Promise<unknown>;
            runtime: {
              eval(code: string): Promise<{ ok: boolean }>;
              on(listener: (event: { type: string; chunk?: string }) => void): void;
            };
          };
          printed: string[];
          waiting: Promise<{ unflushedWrites: boolean }>;
          settled: boolean;
        };
      };
      const told: string[] = [];
      kept.client.runtime.on((event) => {
        if (event.type === 'stdout') told.push(event.chunk ?? '');
      });
      await kept.client.runtime.eval(`let bound;
        try {
          await new Promise((resolve, reject) => {
            const server = require('node:http').createServer();
            server.once('error', reject);
            server.listen(${side}, () => server.close(resolve));
          });
          bound = 'bound';
        } catch (error) { bound = error.code; }
        console.log(JSON.stringify({ hits, bound }));`);
      const inWait = !kept.settled;
      const report = await kept.waiting;
      const disk: Record<string, string> = {};
      for (const path of ['/res/leak.txt', '/res/leak.db', '/res/fd.txt', '/res/stream.txt'])
        disk[path] = await kept.sandbox.fs
          .readFile(path, 'utf8')
          .catch((error: { code?: string }) => String(error.code));
      void kept.client.dispose();
      void kept.sandbox.dispose();
      return {
        report,
        inWait,
        egress: JSON.parse(told.join('')),
        disk,
        printed: kept.printed.join(''),
      };
    },
    { egress: EGRESS, side: SIDE },
  );
  expect({ seen, outside, ...after }).toEqual({
    seen: {
      'fs sync': 'RIFTY_PROCESS_EXIT',
      'fs callback': 'pending',
      'fs promise': 'pending',
      fd: 'RIFTY_PROCESS_EXIT',
      stream: 'pending',
      sqlite: 'MODULE_NOT_FOUND',
      // Output reaches no one: `printed`.
      'console.log': 'done',
      'console.error': 'done',
      stderr: 'RIFTY_PROCESS_EXIT', // its stream unwinds as `fd 1` (main since the second merge)
      'fd 1': 'RIFTY_PROCESS_EXIT',
      spawn: 'RIFTY_PROCESS_EXIT',
      spawnSync: 'RIFTY_PROCESS_EXIT',
      execSync: 'RIFTY_PROCESS_EXIT',
      exec: 'RIFTY_PROCESS_EXIT',
      fork: 'RIFTY_PROCESS_EXIT',
      Worker: 'RIFTY_PROCESS_EXIT',
      'signal listener': 'done',
      listen: 'RIFTY_PROCESS_EXIT',
      'http.get': 'pending',
      'fetch loopback': 'TypeError: fetch failed',
      'fetch outside': 'RIFTY_PROCESS_EXIT',
      WebSocket: 'RIFTY_PROCESS_EXIT',
      'BroadcastChannel new': 'RIFTY_PROCESS_EXIT',
      'BroadcastChannel open':
        "InvalidStateError: Failed to execute 'postMessage' on 'BroadcastChannel': Channel is closed",
      heard: '',
      names: 'undefined,undefined,undefined,undefined',
      exit: 'RIFTY_PROCESS_EXIT',
      reallyExit: 'RIFTY_PROCESS_EXIT',
      'kill self': 'RIFTY_PROCESS_EXIT',
      abort: 'RIFTY_PROCESS_EXIT',
    },
    outside: [],
    report: { unflushedWrites: false, resident: null },
    inWait: true,
    egress: { hits: [], bound: 'bound' },
    disk: {
      '/res/leak.txt': 'ENOENT',
      '/res/leak.db': 'ENOENT',
      '/res/fd.txt': '',
      '/res/stream.txt': '',
    },
    printed: '',
  });
});

/**
 * Alive in the wait, as on main for the whole flush: it runs, sends (loopback, outside: the request
 * leaves; to its child: answered), binds (told the page, ended again at its death) and spawns (the
 * child starts). Unheard: its output never reaches the page, and a child that asks the fs waits
 * unanswered (main: both go on). Its death runs no listener; an exit or a throw in the wait runs
 * 'exit' as Node's, never 'beforeExit'.
 */
const inWait = (exit: 'ran' | 'not run') => ({
  heardStop: true,
  seen: {
    'typeof postMessage': 'undefined',
    'typeof XMLHttpRequest': 'undefined',
    'typeof indexedDB': 'undefined',
    'typeof self': 'undefined',
    'fs write': 'done',
    'console.log': 'done',
    timer: 'done',
    microtask: 'done',
    'fetch loopback': 'done',
    'fetch outside': 'TypeError: fetch failed',
    'listen new port': 'done',
    'spawn starts': 'done',
    'spawn --version ends': 'done',
    'spawn of a script ends': 'pending',
    'send to child': 'done',
  },
  later: { exit, beforeExit: 'not run' },
  outside: ['/window'],
  report: { unflushedWrites: false, resident: null },
  egress: ['/fetch'],
  disk: {
    '/res/window.txt': 'window',
    '/res/leaf.txt': 'ENOENT',
    '/res/exit.txt': exit === 'ran' ? 'ran' : 'ENOENT',
    '/res/beforeExit.txt': 'ENOENT',
  },
  printed: '',
  // Its ports go at the stop; one it binds in the wait is served and told till its death: declared,
  // backlog `flush-wait-serves-sibling-realms`.
  ports: [[], [SIDE], []],
});
const WINDOW_EXPECTED: Record<keyof typeof WINDOW, unknown> = {
  ways: inWait('not run'),
  'process.exit()': inWait('ran'),
  'an uncaught exception': inWait('ran'),
  // Node v24.16.0: SIGABRT, no 'exit'.
  'process.abort()': inWait('not run'),
};

/** What a program with calls in flight at the stop (alive until its first quiet turn) may do then. */
const WINDOW = {
  ways: '',
  'process.exit()': 'process.exit(3);',
  'an uncaught exception': "setTimeout(() => { throw new Error('boom'); });",
  'process.abort()': 'process.abort();',
} as const;

for (const [mode, end] of Object.entries(WINDOW))
  test(`stopResident(): in the wait before its death (${mode}), the program is alive but unheard`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // `/arm` begins a chain of writes that runs till its tries are over, so it dies then. They begin
    // once the page heard the stop's `ports` []: the stop is taken. Begun and read by the debugger,
    // as the every-way row reads them, not by an input of the program's.
    const cli = `const fs = require('node:fs');
const http = require('node:http');
const { spawn, fork } = require('node:child_process');
const seen = (globalThis.seen = {});
const tried = async ([name, way]) => {
  try {
    const value = await Promise.race([
      Promise.resolve().then(way),
      new Promise((r) => ${HOST_CLOCK}.postTask(() => r(tried), { delay: 1000 })),
    ]);
    seen[name] = value === tried ? 'pending' : 'done';
  } catch (error) {
    seen[name] = typeof error?.code === 'string' ? error.code : error?.name + ': ' + error?.message;
  }
};
const ran = (child) => new Promise((resolve, reject) => child.on('error', reject).on('exit', resolve));
const mark = (name) => () => {
  seen[name] = 'ran';
  try { fs.writeFileSync('/res/' + name + '.txt', 'ran'); } catch {}
};
process.on('exit', mark('exit'));
process.on('beforeExit', mark('beforeExit'));
let kid, n = 0;
http.createServer((q, s) => {
  if (q.url !== '/arm') return s.end('ok');
  fs.writeFileSync('/res/leaf.js', "require('node:fs').writeFileSync('/res/leaf.txt', 'leaf')");
  kid = fork('/res/kid.js');
  (function chain() { if (!globalThis.ended) fs.writeFile('/res/chain.txt', String(++n), chain); })();
  kid.once('message', () => s.end('armed'));
  globalThis.go = async () => {
    // The browser's names stay off its global past the stop (ADR-0703).
    for (const name of ['postMessage', 'XMLHttpRequest', 'indexedDB', 'self'])
      seen['typeof ' + name] = typeof globalThis[name];
    await Promise.all(Object.entries({
      'fs write': () => fs.promises.appendFile('/res/window.txt', 'window'),
      'console.log': () => console.log('WINDOW log'),
      timer: () => new Promise((r) => setTimeout(r, 10)),
      microtask: () => new Promise((r) => queueMicrotask(r)),
      'fetch loopback': () => fetch('http://127.0.0.1:${EGRESS}/fetch'),
      'fetch outside': () => fetch('https://leak.test/window'),
      'listen new port': () => new Promise((r, j) => http.createServer().once('error', j).listen(${SIDE}, r)),
      // A child Worker starts; one that asks the fs waits unanswered (children's fs, ADR-0697).
      'spawn starts': () => new Promise((r, j) => spawn(process.execPath, ['--version']).once('error', j).once('spawn', r)),
      'spawn --version ends': () => ran(spawn(process.execPath, ['--version'])),
      'spawn of a script ends': () => ran(spawn(process.execPath, ['/res/leaf.js'])),
      // Delivered: the child answers it.
      'send to child': () => new Promise((r, j) => {
        kid.once('message', (m) => (m === 'ack window' ? r() : j(new Error(String(m)))));
        kid.send('window', (e) => e && j(e));
      }),
    }).map(tried));
    globalThis.over = true;
    await new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 300 }));
    ${end}
    globalThis.ended = true;
  };
}).listen(${PORT});`;
    const outside: string[] = [];
    page.context().on('request', (request) => {
      if (request.url().includes('leak.test')) outside.push(new URL(request.url()).pathname);
    });
    // Egress is the boundary: the request is seen leaving, then refused at once (no DNS wait).
    await page.context().route('https://leak.test/**', (route) => route.abort());
    const heardStop = await page.evaluate(
      async ({ root, cli, port, egress, hold, worker }) => {
        const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const open = (namespace: string) =>
          sdk.createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { namespace, persistence: 'required' },
            toolchain: {
              workerUrl: `/@fs${root}/${worker}`,
            },
          });
        const sandbox = await open('kit-stop-window');
        const client = await open('kit-stop-window-client');
        const printed: string[] = [];
        sandbox.runtime.on((event: { type: string; chunk?: string }) => {
          if (event.type === 'stdout' || event.type === 'stderr') printed.push(event.chunk ?? '');
        });
        await sandbox.fs.writeFile(
          '/res/kid.js',
          "process.on('message', (m) => process.send('ack ' + m)); process.send('up');",
        );
        await sandbox.fs.writeFile('/res/node_modules/w/cli.js', cli);
        await sandbox.fs.writeFile(
          '/res/node_modules/.bin/w',
          "#!/usr/bin/env node\nimport('../w/cli.js');\n",
        );
        await sandbox.toolchain.startBin({
          cwd: '/res',
          binPath: '/res/node_modules/.bin/w',
          args: [],
          port,
        });
        const listening = await client.runtime.eval(`globalThis.hits = [];
          require('node:http').createServer((q, s) => { hits.push(q.url); s.end('ok'); }).listen(${egress});`);
        if (!listening.ok) throw new Error('no egress server');
        if (!(await sandbox.runtime.eval(hold)).ok) throw new Error('native boundary patch failed');
        if (!(await client.runtime.eval(`await fetch('http://127.0.0.1:${port}/arm')`)).ok)
          throw new Error('not armed');
        // The ports the page is told from the call on.
        const ports: number[][] = [];
        const stopped = new Promise<void>((resolve) =>
          sandbox.runtime.on((event: { type: string; ports?: { port: number }[] }) => {
            if (event.type !== 'ports' || event.ports === undefined) return;
            ports.push(event.ports.map(({ port }) => port));
            if (event.ports.length === 0) resolve();
          }),
        );
        const waiting = sandbox.stopResident();
        const called = performance.now();
        const kept = { sandbox, client, printed, waiting, settled: false, ms: 0, ports };
        void waiting.finally(() => {
          kept.settled = true;
          kept.ms = performance.now() - called;
        });
        Object.assign(globalThis, { kept });
        // Past the liveness bound the stop is taken, its `ports` heard or not.
        return Promise.race([
          stopped.then(() => true),
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500)),
        ]);
      },
      {
        root,
        cli,
        port: PORT,
        egress: EGRESS,
        worker: HELD_BOUND,
        hold: `${nativeReplicaProbeSource}\nobserveNativeReplicaWrites(() => new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 2500 })));`,
      },
    );
    const old = async () => {
      for (const worker of page.workers())
        if (await worker.evaluate(() => 'seen' in globalThis).catch(() => false)) return worker;
      throw new Error('the old Worker is gone');
    };
    const worker = await old();
    await worker.evaluate(() => {
      void (globalThis as unknown as { go(): Promise<void> }).go();
    });
    const seen = await worker.evaluate(async () => {
      while (!('over' in globalThis))
        await new Promise((r) =>
          (
            Reflect.get(globalThis, Symbol.for('rifty.realm.v1')) as HostRealm
          ).browserGlobals.scheduler.postTask(r, { delay: 20 }),
        );
      return { ...(globalThis as unknown as { seen: Record<string, string> }).seen };
    });
    // Past its end and the chain's: what its death, an exit or a throw ran (its listeners).
    const later = await worker
      .evaluate(async () => {
        await new Promise((r) =>
          (
            Reflect.get(globalThis, Symbol.for('rifty.realm.v1')) as HostRealm
          ).browserGlobals.scheduler.postTask(r, { delay: 2500 }),
        );
        const { seen } = globalThis as unknown as { seen: Record<string, string> };
        return { exit: seen.exit ?? 'not run', beforeExit: seen.beforeExit ?? 'not run' };
      })
      .catch(() => 'its Worker is gone');
    const after = await page.evaluate(
      async ({ egress }) => {
        const { kept } = globalThis as unknown as {
          kept: {
            sandbox: {
              dispose(): Promise<unknown>;
              fs: { readFile(path: string, encoding: 'utf8'): Promise<string> };
            };
            client: {
              dispose(): Promise<unknown>;
              runtime: {
                eval(code: string): Promise<{ ok: boolean }>;
                on(listener: (event: { type: string; chunk?: string }) => void): void;
              };
            };
            printed: string[];
            waiting: Promise<{ unflushedWrites: boolean }>;
            settled: boolean;
            ms: number;
            ports: number[][];
          };
        };
        const told: string[] = [];
        kept.client.runtime.on((event) => {
          if (event.type === 'stdout') told.push(event.chunk ?? '');
        });
        await kept.client.runtime.eval('console.log(JSON.stringify(hits))');
        const report = await kept.waiting;
        const disk: Record<string, string> = {};
        for (const path of [
          '/res/window.txt',
          '/res/leaf.txt',
          '/res/exit.txt',
          '/res/beforeExit.txt',
        ])
          disk[path] = await kept.sandbox.fs
            .readFile(path, 'utf8')
            .catch((error: { code?: string }) => String(error.code));
        void kept.client.dispose();
        void kept.sandbox.dispose();
        return {
          report,
          egress: JSON.parse(told.join('')),
          disk,
          printed: kept.printed.join(''),
          ports: kept.ports,
          ms: Math.round(kept.ms),
        };
      },
      { egress: EGRESS },
    );
    const { ms, ...rest } = after;
    const observed = { heardStop, seen, later, outside, ...rest };
    console.log(`window ${mode}: ${ms} ms ${JSON.stringify(observed)}`);
    expect(observed).toEqual(WINDOW_EXPECTED[mode as keyof typeof WINDOW]);
  });

// Past the death nothing rifty runs may wait on what the dead program put in a global's place.
for (const [kind, replace] of [
  ['bluebird as its global Promise', "globalThis.Promise = require('/bb/node_modules/bluebird');"],
  [
    'timers and a queueMicrotask of its own that never call back',
    "for (const name of ['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'clearTimeout']) globalThis[name] = () => 0;",
  ],
] as const)
  test(`stopResident(): a program with ${kind} is saved as any`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const bluebird = kind.startsWith('bluebird');
    const cli = `const fs = require('node:fs');
${bluebird ? replace : ''}
require('node:http').createServer((q, s) => {
  if (q.url === '/go') {
    fs.writeFileSync('/res/own.txt', 'own');
    ${bluebird ? '' : replace}
  }
  s.end('ok');
}).listen(${PORT});`;
    const files = bluebird
      ? {
          'package.json': readFileSync(
            `${root}/tests/registry-locks/${BLUEBIRD}/package.json`,
            'utf8',
          ),
          ...registryLockFile('package-lock.json', BLUEBIRD),
        }
      : {};
    const observed = await inPage<{ report: unknown; ms: number; disk: Record<string, string> }>(
      page,
      `kit-stop-own-${bluebird ? 'promise' : 'timers'}`,
      cli,
      `
      const files = ${JSON.stringify(files)};
      for (const [name, text] of Object.entries(files)) await sandbox.fs.writeFile('/bb/' + name, text);
      if ('package.json' in files) await sandbox.toolchain.install({ cwd: '/bb', registryUrl: '/npm-registry' });
      await start();
      ${client(`kit-stop-own-${bluebird ? 'promise' : 'timers'}-client`)}
      if ((await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/go')).text()))")) !== 'ok')
        throw new Error('not written');
      const called = performance.now();
      const report = await sandbox.stopResident();
      const ms = performance.now() - called;
      void client.dispose();
      return { report, ms, disk: await read(sandbox, ['/res/own.txt']) };
      `,
    );
    console.log(`a program with ${kind}: ${observed.ms.toFixed(0)} ms`);
    expect(observed).toMatchObject({
      report: { unflushedWrites: false, resident: null },
      disk: { '/res/own.txt': 'own' },
    });
    // No bound ended it: neither its own nor the page's.
    expect(observed.ms).toBeLessThan(RESTART_FLUSH_TIMEOUT_MS / 2);
  });

// The wait rows' ends on the shipped bound; the page passes on the stop as it hears it.
for (const [end, how, exit] of [
  ['exits', 'process.exit(3);', 'exit 3'],
  ['throws', "throw new Error('boom');", 'exit 1'],
  ['aborts', 'process.abort();', 'ENOENT'],
] as const)
  test(`stopResident(): a program that ${end} in the wait ${exit === 'ENOENT' ? "runs no 'exit' listener" : "runs its 'exit' listener, whose write is saved"}`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const observed = await inPage<{ report: unknown; disk: Record<string, string> }>(
      page,
      `kit-stop-${end}-in-wait`,
      `const fs = require('node:fs');
process.on('exit', (code) => fs.writeFileSync('/res/exit.txt', 'exit ' + code));
require('node:http').createServer((q, s) => {
  if (q.url !== '/go') return s.end('ok');
  (function chain() { fs.writeFile('/res/chain.txt', 'chain', chain); })();
  new BroadcastChannel('stopped').onmessage = () => { fs.writeFileSync('/res/heard.txt', 'heard'); ${how} };
  s.end('going');
}).listen(${PORT});`,
      `
    await start();
    ${client(`kit-stop-${end}-in-wait-client`)}
    if ((await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/go')).text()))")) !== 'going')
      throw new Error('not going');
    ${cueAtTheStop}
    const report = await sandbox.stopResident();
    void client.dispose();
    return { report, disk: await read(sandbox, ['/res/heard.txt', '/res/exit.txt']) };
    `,
    );
    // `false`: its own end, not the bound's.
    expect(observed).toEqual({
      report: { unflushedWrites: false, resident: null },
      disk: { '/res/heard.txt': 'heard', '/res/exit.txt': exit },
    });
  });

// Its result is the death's making or beside it: past the stop only the page's own file answers pass. An
// exit's waits for the flush; an entry's own error does not, and would come first.
for (const [end, how] of [
  ['exits', 'process.exit(0);'],
  ["fails with its entry's error", "throw new Error('boom');"],
] as const)
  test(`stopResident(): a runBin that ${end} in the wait rejects as the Worker's end, its writes saved`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const observed = await inPage<{
      report: unknown;
      outcome: string;
      disk: Record<string, string>;
    }>(
      page,
      `kit-stop-run-bin-${how.length}`,
      '',
      `
    await sandbox.fs.writeFile('/res/node_modules/h/ends.mjs', ${JSON.stringify(`import fs from 'node:fs';
import http from 'node:http';
(function chain() { fs.writeFile('/res/chain.txt', 'chain', chain); })();
http.createServer((q, s) => s.end('ok')).listen(${PORT}, () => console.log('RUNS'));
await new Promise((r) => { new BroadcastChannel('stopped').onmessage = r; });
fs.writeFileSync('/res/end.txt', 'end');
${how}`)});
    await sandbox.fs.writeFile('/res/node_modules/.bin/h', "#!/usr/bin/env node\\nimport('../h/ends.mjs');\\n");
    let outcome = 'pending';
    sandbox.toolchain.runBin({ cwd: '/res', binPath: '/res/node_modules/.bin/h', args: [] }).then(
      (result) => { outcome = 'resolved ' + JSON.stringify(result); },
      (error) => { outcome = error.name + ': ' + error.message; },
    );
    while (!out.includes('RUNS')) await new Promise((resolve) => setTimeout(resolve, 10));
    // Held flush writes keep the Worker while its result settles.
    await hold(3000);
    ${cueAtTheStop}
    const report = await sandbox.stopResident();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { report, outcome, disk: await read(sandbox, ['/res/end.txt']) };
    `,
    );
    expect(observed).toEqual({
      report: { unflushedWrites: false, resident: null },
      outcome: 'WorkerTerminated: Worker was disposed',
      disk: { '/res/end.txt': 'end' },
    });
  });

test('stopResident(): in the wait a program reaches its child, starts another, asks another sandbox and the outside', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // The wait rows' sends on the shipped bound. Each child tells the page itself; held flush
  // writes (3 s) keep the Worker, and its children, past the program's end.
  const outside: string[] = [];
  page.context().on('request', (request) => {
    if (request.url().includes('leak.test')) outside.push(new URL(request.url()).pathname);
  });
  // The boundary: seen leaving, refused at once (no DNS wait).
  await page.context().route('https://leak.test/**', (route) => route.abort());
  const observed = await inPage<{ heard: string[]; hits: string[] }>(
    page,
    'kit-stop-child-in-wait',
    `const fs = require('node:fs');
const { fork, spawn } = require('node:child_process');
const kid = fork('/res/kid.js');
kid.once('message', () => console.log('KID'));
require('node:http').createServer((q, s) => {
  if (q.url !== '/go') return s.end('ok');
  (function chain() { fs.writeFile('/res/chain.txt', 'chain', chain); })();
  new BroadcastChannel('stopped').onmessage = () => {
    kid.send('sent');
    fetch('http://127.0.0.1:${EGRESS}/wait').catch(() => {});
    fetch('https://leak.test/wait').catch(() => {});
    spawn(process.execPath, ['-e', "new BroadcastChannel('kids').postMessage('started')"]);
  };
  s.end('going');
}).listen(${PORT});`,
    `
    await sandbox.fs.writeFile('/res/kid.js', "process.on('message', (m) => new BroadcastChannel('kids').postMessage(m)); process.send('up');");
    await start();
    while (!out.includes('KID')) await new Promise((resolve) => setTimeout(resolve, 10));
    ${client('kit-stop-child-in-wait-client')}
    await client.ask("globalThis.hits = []; await new Promise((r) => require('node:http').createServer((q, s) => { hits.push(q.url); s.end(); }).listen(${EGRESS}, r)); console.log(1)");
    await hold(3000);
    const heard = [];
    const both = new Promise((resolve) => {
      const kids = new BroadcastChannel('kids');
      kids.onmessage = ({ data }) => { heard.push(data); if (heard.length === 2) resolve(); };
    });
    if ((await client.ask("console.log(JSON.stringify(await (await fetch('http://127.0.0.1:${PORT}/go')).text()))")) !== 'going')
      throw new Error('not going');
    ${cueAtTheStop}
    const waiting = sandbox.stopResident();
    await Promise.race([both, waiting]);
    await waiting;
    const hits = await client.ask('console.log(JSON.stringify(hits))');
    void client.dispose();
    return { heard: heard.sort(), hits };
    `,
  );
  expect({ ...observed, outside }).toEqual({
    heard: ['sent', 'started'],
    hits: ['/wait'],
    outside: ['/wait'],
  });
});

for (const caller of callers)
  test(`${caller}(): a runBin in flight ends as on main, never as a clean exit`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const observed = await inPage<{ unflushed: boolean; outcome: string }>(
      page,
      `kit-stop-run-bin-${caller}`,
      `require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`,
      `
      await sandbox.fs.writeFile('/res/node_modules/h/hang.js', "console.log('HANG'); setInterval(() => {}, 1000);");
      await sandbox.fs.writeFile('/res/node_modules/.bin/h', "#!/usr/bin/env node\\nimport('../h/hang.js');\\n");
      let outcome = 'pending';
      sandbox.toolchain.runBin({ cwd: '/res', binPath: '/res/node_modules/.bin/h', args: [] }).then(
        (result) => { outcome = 'resolved ' + JSON.stringify(result); },
        (error) => { outcome = error.name + ': ' + error.message; },
      );
      while (!out.includes('HANG')) await new Promise((resolve) => setTimeout(resolve, 10));
      sandbox.runtime.writeFile('/res/pending.txt', 'pending');
      const report = await ${call(caller)};
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { unflushed: report.unflushedWrites, outcome };
      `,
    );
    expect(observed).toEqual({
      unflushed: false,
      outcome: 'WorkerTerminated: Worker was disposed',
    });
  });

for (const caller of callers)
  test(`${caller}(): an eval in flight at the stop never answers; it ends with the Worker`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const observed = await inPage<{ unflushed: boolean; outcome: string; late: boolean }>(
      page,
      `kit-stop-eval-${caller}`,
      `require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`,
      `
      await start();
      await hold(3000);
      let outcome = 'pending';
      // Its code resumes after the stop, on the host clock: the guest's own timers die with it.
      sandbox.runtime
        .eval("console.log('EVAL'); await new Promise((r) => ${HOST_CLOCK}.postTask(r, { delay: 600 })); console.log('LATE');")
        .then(
          (result) => { outcome = 'resolved ' + JSON.stringify(result); },
          (error) => { outcome = error.name + ': ' + error.message; },
        );
      while (!out.includes('EVAL')) await new Promise((resolve) => setTimeout(resolve, 10));
      sandbox.runtime.writeFile('/res/pending.txt', 'pending');
      const report = await ${call(caller)};
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { unflushed: report.unflushedWrites, outcome, late: out.includes('LATE') };
      `,
    );
    expect(observed).toEqual({
      unflushed: false,
      outcome: 'WorkerTerminated: Worker was disposed',
      late: false,
    });
  });

test("stopResident(): a server an eval binds in the wait goes at the death, not at the Worker's end", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // Not a run's: the death's own end of the net is all that closes it (a run's port also goes with
  // the run, the wait row). It binds as it hears of the stop from the page, and its writes without a
  // pause keep it till its bound; each held flush write (3 s) keeps the Worker past that. Without the
  // death's end the port goes with the Worker, a request to it hanging till then.
  const observed = await inPage<{
    unflushed: boolean;
    ports: number[][];
    after: unknown;
    inWait: boolean;
    heldPast: boolean;
  }>(
    page,
    'kit-stop-eval-port',
    `require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`,
    `
    await start();
    ${client('kit-stop-eval-port-client')}
    await hold(3000);
    const ports = [];
    sandbox.runtime.on((event) => { if (event.type === 'ports') ports.push(event.ports.map(({ port }) => port)); });
    void sandbox.runtime
      .eval("const fs = require('node:fs'); (function chain() { fs.writeFile('/res/e.txt', 'e', chain); })(); console.log('EVAL'); await new Promise((r) => { new BroadcastChannel('stopped').onmessage = r; }); require('node:http').createServer((q, s) => s.end('eval')).listen(${SIDE}); await new Promise(() => {});")
      .catch(() => {});
    while (!out.includes('EVAL')) await new Promise((resolve) => setTimeout(resolve, 10));
    ${cueAtTheStop}
    let settledAt = null;
    const waiting = sandbox.stopResident().finally(() => { settledAt = performance.now(); });
    while (ports.length < 3) await new Promise((resolve) => setTimeout(resolve, 10));
    const emptiedAt = performance.now();
    const after = await client.ask(\`${probe(SIDE)}\`);
    const inWait = settledAt === null;
    const report = await waiting;
    void client.dispose();
    return { unflushed: report.unflushedWrites, ports, after, inWait, heldPast: settledAt - emptiedAt >= 1500 };
    `,
  );
  expect(observed).toEqual({
    unflushed: true, // it wrote on past the bound
    ports: [[], [SIDE], []],
    after: { fetched: 'failed', bound: 'bound' },
    inWait: true,
    heldPast: true,
  });
});

for (const caller of callers)
  test(`${caller}(): an install in flight ends as on main, its stamp too`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    // Its outcome as on main; the stamp's ENOENT is the held storage's fence's too, as on main. The
    // store's seal itself: unit `no-coi-owner-stop.fault.test.ts`.
    const observed = await inPage<{ unflushed: boolean; outcome: string; disk: unknown }>(
      page,
      `kit-stop-install-${caller}`,
      `require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`,
      `
      await sandbox.fs.writeFile('/inst/package.json', '{"name":"inst","version":"1.0.0"}');
      await hold(3000);
      let outcome = 'pending';
      sandbox.toolchain.install({ cwd: '/inst', registryUrl: '/npm-registry' }).then(
        () => { outcome = 'resolved'; },
        (error) => { outcome = error.name + ': ' + error.message; },
      );
      // Its lock is written; its stamp follows its own fence, which the held storage keeps open.
      while (!(await sandbox.fs.readFile('/inst/package-lock.json', 'utf8').then(() => true, () => false)))
        await new Promise((resolve) => setTimeout(resolve, 10));
      const report = await ${call(caller)};
      await new Promise((resolve) => setTimeout(resolve, 0));
      const reader = ${caller === 'dispose' ? 'await open()' : 'sandbox'};
      const disk = await read(reader, ['/inst/package-lock.json', '/inst/node_modules/.rifty-install-stamp.json']);
      if (reader !== sandbox) void reader.dispose();
      return { unflushed: report.unflushedWrites, outcome, disk: Object.fromEntries(Object.entries(disk).map(([path, text]) => [path, text === 'ENOENT' ? text : 'present'])) };
      `,
    );
    expect(observed).toEqual({
      unflushed: false,
      outcome: 'WorkerTerminated: Worker was disposed',
      disk: {
        '/inst/package-lock.json': 'present',
        '/inst/node_modules/.rifty-install-stamp.json': 'ENOENT',
      },
    });
  });

test('stopResident(): a child process is not ended at the stop; its fs requests land nothing new', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/no-coi-harness.html');
  // Declared (backlog flush-wait-serves-sibling-realms): a child's
  // server still answers until the page's end; a forked one's too, its IPC ended at its parent's death (its
  // child hears the dead parent's end…). Its writes reach the owner's store: the first past
  // the stop gets no answer (the writer, held in it, answers nothing either), so it sees no error;
  // each write it saw done is on disk.
  const cli = `const { spawn } = require('node:child_process');
spawn('node', ['/res/server.js'], { stdio: 'inherit' });
spawn('node', ['/res/writer.js'], { stdio: 'inherit' });
require('node:http').createServer((q, s) => s.end('ok')).listen(${PORT});`;
  const observed = await inPage<{
    unflushed: boolean;
    during: unknown;
    writer: unknown;
    inWait: boolean;
    after: unknown;
    seen: number;
    persisted: number;
  }>(
    page,
    'kit-stop-child',
    cli,
    `
    await sandbox.fs.writeFile('/res/server.js', "require('node:http').createServer((q, s) => s.end('child')).listen(${SIDE}, () => console.log('LISTENING'));");
    await sandbox.fs.writeFile('/res/writer.js', "const fs = require('node:fs'); let n = 0; const errors = []; setInterval(() => { try { fs.writeFileSync('/res/child.txt', String(++n)); console.log('K ' + n); } catch (error) { errors.push(error.code); } }, 20); require('node:http').createServer((q, s) => s.end(JSON.stringify(errors))).listen(${EGRESS});");
    await start();
    ${client('kit-stop-child-client')}
    while (!out.includes('LISTENING') || !out.includes('K 20'))
      await new Promise((resolve) => setTimeout(resolve, 10));
    await hold(5000);
    // A write past the hold, so the flush has one to wait on (else the wait may be over in 1 s).
    const held = out.length;
    while (!out.slice(held).some((line) => line.startsWith('K ')))
      await new Promise((resolve) => setTimeout(resolve, 10));
    let settled = false;
    const waiting = sandbox.stopResident().finally(() => { settled = true; });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const during = settled ? 'settled' : await client.ask(\`${probe(SIDE)}\`);
    const writer = await client.ask(\`
      let answer;
      try { answer = await (await fetch('http://127.0.0.1:${EGRESS}/', { signal: AbortSignal.timeout(1500) })).text(); }
      catch (error) { answer = error.name; }
      console.log(JSON.stringify(answer));\`);
    const inWait = !settled;
    const report = await waiting;
    const after = await client.ask(\`${probe(SIDE)}\`);
    void client.dispose();
    const seen = Math.max(...out.filter((line) => line.startsWith('K ')).map((line) => Number(line.slice(2))));
    const persisted = Number((await read(sandbox, ['/res/child.txt']))['/res/child.txt']);
    return { unflushed: report.unflushedWrites, during, writer, inWait, after, seen, persisted };
    `,
  );
  expect(observed).toMatchObject({
    unflushed: false,
    during: { fetched: 'child', bound: 'EADDRINUSE' },
    writer: 'TimeoutError',
    inWait: true,
    after: { fetched: 'failed', bound: 'bound' },
  });
  expect(observed.persisted).toBeGreaterThanOrEqual(observed.seen);
});

for (const caller of callers)
  test(`${caller}(): no toolchain Worker is kept`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.goto('/no-coi-harness.html');
    const toolchainWorkers = () =>
      page.workers().filter((worker) => worker.url().includes('no-coi-toolchain-worker')).length;
    const before = await page.evaluate(
      async ({ root, port }) => {
        const sdk = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await sdk.createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace: 'kit-stop-workers', persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        await sandbox.fs.writeFile(
          '/res/node_modules/w/cli.js',
          `require('node:http').createServer((q, s) => s.end('ok')).listen(${port});`,
        );
        await sandbox.fs.writeFile(
          '/res/node_modules/.bin/w',
          "#!/usr/bin/env node\nimport('../w/cli.js');\n",
        );
        await sandbox.toolchain.startBin({
          cwd: '/res',
          binPath: '/res/node_modules/.bin/w',
          args: [],
          port,
        });
        (globalThis as { kept?: unknown }).kept = sandbox;
      },
      { root, port: PORT },
    );
    void before;
    expect(toolchainWorkers()).toBe(1);
    await page.evaluate(async (caller) => {
      const sandbox = (
        globalThis as unknown as { kept: Record<string, (arg?: unknown) => Promise<unknown>> }
      ).kept;
      await (caller === 'restart' ? sandbox.restart({ preview: { src: '' } }) : sandbox[caller]());
    }, caller);
    await expect.poll(toolchainWorkers).toBe(caller === 'dispose' ? 0 : 1);
    await page.evaluate(() =>
      (globalThis as unknown as { kept: { dispose(): Promise<unknown> } }).kept.dispose(),
    );
    await expect.poll(toolchainWorkers).toBe(0);
  });
