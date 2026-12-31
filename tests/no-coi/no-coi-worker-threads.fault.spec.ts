import type { Page } from '@playwright/test';
import { expect, test } from './fixtures/test.ts';

// What must not outlive its program, hang or go unsaid when a thread without isolation is cut short.

type Files = Readonly<Record<string, string>>;
interface Outcome {
  readonly status: string;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function openProject(page: Page, options: { skipServiceWorker?: true } = {}): Promise<void> {
  await page.goto('/no-coi-harness.html');
  await page.evaluate(
    async ({ root, options }) => {
      const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
      const sandbox = await createSandbox({
        requireCrossOriginIsolation: false,
        ...(options.skipServiceWorker ? options : { serviceWorkerUrl: '/sw.js' }),
        storage: { persistence: 'ephemeral' },
        toolchain: {
          workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
        },
      });
      Reflect.set(globalThis, 'faults', { sandbox, project: sandbox.project({ root: '/app' }) });
    },
    { root: process.cwd(), options },
  );
}

/** `stopAt`: Stop once its output says so. */
const run = (page: Page, files: Files, stopAt?: string, line = 'node main.cjs'): Promise<Outcome> =>
  page.evaluate(
    async ({ files, stopAt, line }) => {
      const { project } = Reflect.get(globalThis, 'faults');
      for (const [path, text] of Object.entries(files)) await project.fs.writeFile(path, text);
      const running = project.run(line);
      let seen = '';
      running.onOutput(({ chunk }: { chunk: string }) => {
        const before = seen.includes(stopAt ?? '\0');
        seen += chunk;
        if (stopAt !== undefined && !before && seen.includes(stopAt)) void running.stop();
      });
      const hung = setTimeout(() => void running.stop(), 30_000);
      const { status, exitCode, stdout, stderr } = await running.completion;
      clearTimeout(hung);
      return { status, exitCode, stdout, stderr };
    },
    { files, stopAt, line },
  );

/** A next program watches the files the threads wrote every 5 ms, over 60 such turns of its own. */
const stillWritten = async (page: Page, ...paths: readonly string[]): Promise<string> =>
  (
    await run(page, {
      'main.cjs': `const fs = require('node:fs');
const files = ${JSON.stringify(paths)};
const read = () => files.map((file) => fs.readFileSync(file, 'utf8')).join();
const first = read();
let turns = 0;
const timer = setInterval(() => { if (++turns < 60) return; clearInterval(timer); console.log(first.length > 0, read() === first ? 'still' : 'written'); }, 5);
`,
    })
  ).stdout;

/** Its Workers but the owner's own: a thread's have their page's name for a child realm. */
const realms = (page: Page): Promise<number> =>
  Promise.all(
    page.workers().map((worker) => worker.evaluate(() => self.name).catch(() => 'gone')),
  ).then((names) => names.filter((name) => name.startsWith('rifty-no-coi-node-child')).length);

const COUNTING = `const fs = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
let n = 0;
fs.writeFileSync('count-' + workerData + '.txt', '0');
parentPort.postMessage('up');
setInterval(() => fs.writeFileSync('count-' + workerData + '.txt', String(++n)), 5);
`;

test('Stop ends a program with its live threads, nested and busy ones too', async ({ page }) => {
  await openProject(page);
  const outcome = await run(
    page,
    {
      'main.cjs': `const { Worker } = require('node:worker_threads');
let up = 0;
for (const [file, workerData] of [['count.cjs', 'a'], ['nest.cjs', 'b'], ['spin.cjs', 'c']])
  new Worker('./' + file, { workerData }).on('message', () => { if (++up === 3) console.log('all up'); });
`,
      'count.cjs': COUNTING,
      'nest.cjs': `const { Worker, parentPort } = require('node:worker_threads');
new Worker('./count.cjs', { workerData: 'nested' }).on('message', (m) => parentPort.postMessage(m));
`,
      'spin.cjs': "require('node:worker_threads').parentPort.postMessage('up'); for (;;);",
    },
    'all up',
  );
  // Ctrl-C's, as with any program.
  expect(outcome).toMatchObject({ exitCode: 130 });
  await expect.poll(() => realms(page)).toBe(0);
  expect(await stillWritten(page, 'count-a.txt', 'count-nested.txt')).toBe('true still\n');
});

test('Stop, time after time, keeps no Worker of the realms it replaced', async ({ page }) => {
  await openProject(page);
  for (let i = 0; i < 8; i++)
    await run(
      page,
      {
        'main.cjs': `const { Worker } = require('node:worker_threads');
let up = 0;
for (const file of ['./idle.cjs', './idle.cjs', './spin.cjs']) new Worker(file).on('message', () => { if (++up === 3) console.log('all up'); });
`,
        'idle.cjs':
          "require('node:worker_threads').parentPort.postMessage('up'); setInterval(() => {}, 1000);",
        'spin.cjs': "require('node:worker_threads').parentPort.postMessage('up'); for (;;);",
      },
      'all up',
    );
  // Chromium keeps a Worker whose own Worker was terminated just before it (ADR-0548): not even its
  // name can be asked then, so they are counted.
  await expect.poll(() => page.workers().filter((w) => w.url().includes('no-coi')).length).toBe(1);
});

test('a program that ends leaves no thread: by exit, by its own error, with a thread that spins', async ({
  page,
}) => {
  await openProject(page);
  for (const [end, exitCode] of [
    ['process.exit(4)', 4],
    ["throw new Error('main fails')", 1],
    ['w.unref()', 0],
  ] as const) {
    const outcome = await run(page, {
      'main.cjs': `const { Worker } = require('node:worker_threads');
new Worker('./spin.cjs').unref();
const w = new Worker('./count.cjs', { workerData: 'end' });
w.once('message', () => { ${end}; });
`,
      'count.cjs': COUNTING,
      'spin.cjs': 'for (;;);',
    });
    expect(outcome, end).toMatchObject({ status: 'exited', exitCode });
    await expect.poll(() => realms(page), { message: end }).toBe(0);
    expect(await stillWritten(page, 'count-end.txt'), end).toBe('true still\n');
  }
});

test('the next program of a line runs after one that left its threads behind', async ({ page }) => {
  await openProject(page);
  const outcome = await run(
    page,
    {
      'main.cjs': `new (require('node:worker_threads').Worker)('./count.cjs', { workerData: 'line' }).on('message', () => { console.log('a'); process.exit(0); });`,
      'count.cjs': COUNTING,
      'next.cjs': "console.log('b');",
    },
    undefined,
    'node main.cjs && node next.cjs',
  );
  expect(outcome).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'a\nb\n' });
});

test('what a bin leaves behind goes with it, however it ends, and the next one is not held', async ({
  page,
}) => {
  // A held one is this limit.
  test.setTimeout(60_000);
  await openProject(page);
  const ends = await page.evaluate(async () => {
    const { sandbox, project } = Reflect.get(globalThis, 'faults');
    await project.fs.writeFile(
      'idle.cjs',
      "require('node:worker_threads').parentPort.postMessage('up'); setInterval(() => {}, 1000);",
    );
    const program = (then: string): string => `const { Worker } = require('node:worker_threads');
const w = new Worker('/app/idle.cjs');
w.once('message', () => { w.unref(); ${then} });
`;
    const bins = {
      // Its thread's end is told a turn later: never, the process has ended.
      'exit-listener': program("process.on('exit', () => w.terminate());"),
      plain: program('w.terminate();'),
      // The entry's own error; its realm cannot be put back, but a failed bin keeps it.
      fails: `new (require('node:worker_threads').Worker)('/app/idle.cjs').unref();
Object.defineProperty(globalThis, 'mine', { value: 1 });
throw new Error('bin fails');
`,
      'takes-promise': program(
        "globalThis.Promise = class { constructor() { throw new Error('taken'); } };",
      ),
    };
    const ended: [string, unknown][] = [];
    for (const [name, text] of Object.entries(bins)) {
      const binPath = `/app/node_modules/.bin/${name}`;
      await sandbox.fs.writeFile(`/app/node_modules/bins/${name}.cjs`, text);
      await sandbox.fs.writeFile(binPath, `#!/usr/bin/env node\nimport('../bins/${name}.cjs');\n`);
      const end = await sandbox.toolchain.runBin({ cwd: '/app', binPath, args: [] }).then(
        ({ exitCode }: { exitCode: number }) => exitCode,
        (error: Error) => error.message,
      );
      ended.push([name, end]);
    }
    return ended;
  });
  expect(ends).toEqual([
    ['exit-listener', 0],
    ['plain', 0],
    ['fails', expect.stringContaining('bin fails')],
    ['takes-promise', 0],
  ]);
  await expect.poll(() => page.workers().filter((w) => w.url().includes('no-coi')).length).toBe(1);
});

test('a process a thread started is gone from the table with that thread', async ({ page }) => {
  await openProject(page);
  // Node's go on after `terminate()`; here they end with their thread, and must not seem alive.
  const outcome = await run(page, {
    'main.cjs': `require('node:child_process').fork('./owner.cjs').on('exit', (code) => console.log('owner', code));`,
    'owner.cjs': `const { Worker } = require('node:worker_threads');
const w = new Worker('./thread.cjs');
const alive = (pid) => { try { return process.kill(pid, 0); } catch (e) { return e.code; } };
w.on('message', async (pids) => {
  console.log(pids.map(alive).join());
  await w.terminate();
  console.log(pids.map(alive).join());
  process.exit(0);
});
`,
    'thread.cjs': `const { fork } = require('node:child_process');
const child = fork('./child.cjs');
child.on('message', (pid) => require('node:worker_threads').parentPort.postMessage([child.pid, pid]));
`,
    'child.cjs': `const next = require('node:child_process').fork('./leaf.cjs');
next.on('message', () => process.send(next.pid));
`,
    'leaf.cjs': "process.send('up'); setInterval(() => {}, 1000);",
  });
  expect(outcome).toMatchObject({
    exitCode: 0,
    stdout: 'true,true\nESRCH,ESRCH\nowner 0\n',
  });
  await expect.poll(() => realms(page)).toBe(0);
});

test('a thread waits for a creator that is busy past every start, and loses nothing', async ({
  page,
}) => {
  await openProject(page);
  const outcome = await run(page, {
    'main.cjs': `const { Worker } = require('node:worker_threads');
const w = new Worker('./work.cjs');
for (let i = 0; i < 50; i++) w.postMessage(i);
const until = Date.now() + 4000;
while (Date.now() < until);
let sum = 0;
w.on('message', (m) => { sum += m; if (m === 49) w.postMessage('end'); });
w.on('exit', (code) => console.log(code, sum, require('node:fs').readFileSync('done.txt', 'utf8')));
`,
    'work.cjs': `const { parentPort } = require('node:worker_threads');
parentPort.on('message', (m) => {
  if (m !== 'end') return parentPort.postMessage(m);
  require('node:fs').writeFileSync('done.txt', 'done');
  parentPort.close();
});
`,
  });
  expect(outcome).toEqual({ status: 'exited', exitCode: 0, stdout: '0 1225 done\n', stderr: '' });
});

test("a thread whose Worker does not load is its 'error' and 'exit' 1", async ({ page }) => {
  await openProject(page);
  await page.context().route('**/no-coi-toolchain-worker.ts*', (route) => route.abort());
  const outcome = await run(page, {
    'main.cjs': `const { Worker } = require('node:worker_threads');
new Worker('./never.cjs').on('error', (e) => console.log('error', e.message.length > 0)).on('exit', (code) => console.log('exit', code));
`,
    'never.cjs': '',
  });
  expect(outcome).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'error true\nexit 1\n' });
});

test('what needs shared memory is refused by name, and a program that catches it goes on', async ({
  page,
}) => {
  await openProject(page);
  const outcome = await run(page, {
    'main.cjs': `const { Worker, MessageChannel, receiveMessageOnPort } = require('node:worker_threads');
const said = (what, call) => { try { call(); console.log(what, 'no throw'); } catch (e) { console.log(what, e.name, e.feature); } };
const shared = new SharedArrayBuffer(8);
said('workerData', () => new Worker('./echo.cjs', { workerData: { shared } }));
const w = new Worker('./echo.cjs');
said('postMessage', () => w.postMessage({ shared }));
said('port', () => { const { port1 } = new MessageChannel(); w.postMessage(port1, [port1]); });
said('receive', () => receiveMessageOnPort(new MessageChannel().port1));
w.on('message', (m) => { console.log(m); w.terminate(); });
w.postMessage('still open');
`,
    'echo.cjs': `const { parentPort } = require('node:worker_threads');
parentPort.on('message', (m) => {
  try { parentPort.postMessage(new SharedArrayBuffer(8)); } catch (e) { parentPort.postMessage(m + ' ' + e.feature); }
});
`,
  });
  const memory = 'NotImplementedError worker_threads.Worker.shared-memory';
  expect(outcome).toEqual({
    status: 'exited',
    exitCode: 0,
    stdout: `workerData ${memory}
postMessage ${memory}
port NotImplementedError worker_threads.Worker.postMessage.port
receive NotImplementedError worker_threads.receiveMessageOnPort
still open worker_threads.Worker.shared-memory
`,
    stderr: '',
  });
  await expect.poll(() => realms(page)).toBe(0);
});

test('a program refused a port for its new thread ends, taken or not', async ({ page }) => {
  await openProject(page);
  const PORT = 'worker_threads.Worker.postMessage.port';
  const files = (main: string) => ({
    'main.cjs': `const { Worker, MessageChannel } = require('node:worker_threads');
const pool = () => { const w = new Worker('./thread.cjs'); w.on('message', (m) => { console.log(m); w.unref(); }); const { port1, port2 } = new MessageChannel(); port2.on('message', () => {}); try { w.postMessage({ port1 }, [port1]); } catch (e) { e.worker = w; e.port = port1; throw e; } };
${main}`,
    'thread.cjs':
      "const { parentPort } = require('node:worker_threads'); parentPort.on('message', (m) => parentPort.postMessage('heard ' + m));",
    'parent.cjs':
      "require('node:child_process').fork('./main.cjs').on('exit', (code) => console.log('child', code));",
  });
  // Not taken: Node ends a program at an uncaught error, its threads with it.
  for (const main of ['pool();', '(async () => pool())();']) {
    const thrown = await run(page, files(main));
    expect.soft(thrown, main).toMatchObject({ status: 'failed', exitCode: null, stdout: '' });
    expect.soft(thrown.stderr, main).toContain(`Not implemented: ${PORT}`);
  }
  // Taken: the thread waits for a first message that never comes (`ng build`, over piscina).
  const silent = await run(page, files('try { pool(); } catch {}'));
  expect.soft(silent).toMatchObject({ status: 'exited', exitCode: 1, stdout: '' });
  expect.soft(silent.stderr).toContain(`Not implemented: ${PORT}`);
  const told = await run(
    page,
    files("try { pool(); } catch (e) { console.error('told'); process.exitCode = 127; }"),
  );
  expect.soft(told).toMatchObject({ exitCode: 127, stderr: 'told\n' });
  const child = await run(page, files('try { pool(); } catch {}'), undefined, 'node parent.cjs');
  expect.soft(child).toMatchObject({ exitCode: 0, stdout: 'child 1\n' });
  // Its program closes the port and speaks to it without one, or ends it: it holds the program again.
  const goesOn = await run(
    page,
    files(`try { pool(); } catch (e) { e.port.close(); setTimeout(() => e.worker.postMessage('a word'), 50); }
try { pool(); } catch (e) { e.port.close(); e.worker.terminate().then((code) => console.log('ended', code)); }`),
  );
  expect.soft(goesOn.exitCode).toBe(0);
  expect.soft(goesOn.stdout.split('\n').sort()).toEqual(['', 'ended 1', 'heard a word']);
  await expect.poll(() => realms(page)).toBe(0);
});

/** `r`: calls the import `s`, then sleeps in `memory.atomic.wait32` for ever, as a joined Rust thread does. */
const WAITS = `const bytes = Buffer.from('0061736d010000000104016000000' + '20f020165016d02030101016501730000030201000705010172000' + '10a11010f00100041004100427ffe0102001a0b', 'hex');
const memory = new WebAssembly.Memory({ initial: 1, maximum: 1, shared: true });
const enter = (s) => new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { m: memory, s } }).exports.r();
`;

test('shared memory refused to WebAssembly ends the program by name, where it would wait for ever', async ({
  page,
}) => {
  await openProject(page);
  const NAME = 'Not implemented: worker_threads.Worker.shared-memory';
  const never = 'setInterval(() => {}, 1000);';
  // emnapi's order (`@tailwindcss/oxide-wasm32-wasi`): the first refusal is dropped, the next post is not.
  const glue = `${WAITS}const { Worker } = require('node:worker_threads');
process.on('exit', () => console.log('exit listener'));
enter(() => { const w = new Worker('./never.cjs'); try { w.postMessage({ memory }); } catch {} w.postMessage('start'); });
console.log('went on');
`;
  const main = await run(page, { 'main.cjs': glue, 'never.cjs': never });
  expect(main).toMatchObject({ status: 'failed', exitCode: null, stdout: '' });
  expect(main.stderr).toContain(NAME);
  // Glue that drops every throw: a child asleep in WebAssembly is ended by its parent.
  const child = await run(page, {
    'main.cjs': `require('node:child_process').fork('./asleep.cjs').on('exit', (code) => console.log('child', code));`,
    'asleep.cjs': `${WAITS}const { Worker } = require('node:worker_threads');
enter(() => { const w = new Worker('./never.cjs'); for (const m of [{ memory }, 'start']) try { w.postMessage(m); } catch {} });
`,
    'never.cjs': never,
  });
  expect(child).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'child 1\n' });
  expect(child.stderr).toContain(NAME);
  await expect.poll(() => realms(page)).toBe(0);
  // Glue that takes the refusal and gives its thread up: the compiled code goes on without one.
  const handled = await run(page, {
    'main.cjs': `${WAITS}const { Worker } = require('node:worker_threads');
const spawn = () => { const w = new Worker('./never.cjs'); try { w.postMessage({ memory }); } catch (e) { console.log(e.feature); w.terminate(); } };
const start = () => { try { new Worker('./never.cjs', { workerData: { memory } }); } catch (e) { console.log(e.feature); } };
const copy = () => { const w = new Worker('./never.cjs'); try { w.postMessage(new SharedArrayBuffer(4)); } catch { w.postMessage(new Uint8Array(4)); console.log('a copy'); w.terminate(); } };
enter(() => { spawn(); start(); copy(); Atomics.store(new Int32Array(memory.buffer), 0, 1); });
console.log('went on');
`,
    'never.cjs': never,
  });
  expect(handled).toMatchObject({
    exitCode: 0,
    stdout:
      'worker_threads.Worker.shared-memory\nworker_threads.Worker.shared-memory\na copy\nwent on\n',
  });
  // From a program's own code the same post is its to catch.
  const caught = await run(page, {
    'main.cjs': `${WAITS}const { Worker } = require('node:worker_threads');
const w = new Worker('./never.cjs');
try { w.postMessage({ memory }); } catch (e) { console.log(e.feature); }
w.terminate().then(() => console.log('lives'));
`,
    'never.cjs': never,
  });
  expect(caught).toMatchObject({
    exitCode: 0,
    stdout: 'worker_threads.Worker.shared-memory\nlives\n',
  });
});

test('a signal of a thread to its own process is refused aloud where that is the main program', async ({
  page,
}) => {
  await openProject(page);
  // Node ends the process by it (143). The main program shares the owner's realm, pid 1.
  const outcome = await run(page, {
    'main.cjs': `new (require('node:worker_threads').Worker)('./kill.cjs').on('message', (m) => console.log(m));`,
    'kill.cjs': `const { parentPort } = require('node:worker_threads');
try { process.kill(process.pid, 'SIGTERM'); parentPort.postMessage('sent'); } catch (e) { parentPort.postMessage(e.code); }
`,
  });
  expect(outcome).toMatchObject({ exitCode: 0, stdout: 'EPERM\n' });
});

test('without a Service Worker `new Worker` is refused by name, before anything starts', async ({
  page,
}) => {
  await openProject(page, { skipServiceWorker: true });
  const outcome = await run(page, {
    'main.cjs': `try { new (require('node:worker_threads').Worker)('./x.cjs'); }
catch (e) { console.log(e.name, e.feature); }
`,
  });
  expect(outcome).toMatchObject({
    exitCode: 0,
    stdout: 'NotImplementedError worker_threads.Worker\n',
  });
});
