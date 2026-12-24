import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { type Page, type Route, expect, test } from '@playwright/test';
import { bootOwner, closeOwner, gotoHarness, removeOwnerPath, writeOwnerFile } from './fixtures.ts';
import { runOwnerCommand } from './fixtures/message-port-ref-cases.ts';
import { servePublishedAssets } from './fixtures/published-assets.ts';

// The published kernel Worker is a small entry that asks for the kernel with `import()`: Chromium
// keeps compiled code for that, not for a Worker's static imports. Here the kernel comes late or not
// at all, and what the parent did meanwhile must end as before.

const FILES: Readonly<Record<string, string>> = {
  'child.cjs': `let input = '';
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  console.log(JSON.stringify([process.argv.slice(2), process.env.EARLY, input]));
  process.exit(5);
});`,
  'thread.cjs': `const { parentPort, workerData } = require('node:worker_threads');
const seen = [workerData.word];
let byPort;
const done = () => {
  if (seen.length < 8 || byPort === undefined) return;
  parentPort.postMessage([...seen, byPort]);
  setTimeout(() => process.exit(6), 20);
};
parentPort.on('message', (value) => {
  seen.push(typeof value);
  if (typeof value === 'object') value.port.onmessage = ({ data }) => { byPort = data; value.port.close(); done(); };
  else seen.push(value);
  done();
});`,
  'late-process.cjs': `const child = require('node:child_process').spawn(process.execPath, ['child.cjs', 'a', 'b c'], {
  env: { ...process.env, EARLY: 'yes' }, stdio: ['pipe', 'inherit', 'inherit'],
});
child.stdin.write('one ');
child.stdin.write('two ');
child.stdin.end('three');
child.on('exit', (...end) => console.log('exit', ...end));`,
  'late-thread.cjs': `const { Worker, MessageChannel } = require('node:worker_threads');
const { port1, port2 } = new MessageChannel();
const worker = new Worker('./thread.cjs', { workerData: { word: 'data' } });
worker.postMessage({ port: port2 }, [port2]);
for (const n of [1, 'two', 3]) worker.postMessage(n);
port1.postMessage('through port');
worker.once('message', (seen) => console.log(JSON.stringify(seen)));
worker.on('exit', (code) => { console.log('exit', code); port1.close(); });`,
  // At once, or when the page has seen the child ask for the kernel and wrote `go`.
  'when.cjs': `const { existsSync } = require('node:fs');
module.exports = (act) => {
  if (process.argv[2] === 'at-once') return act();
  const timer = setInterval(() => {
    if (!existsSync('go')) return;
    clearInterval(timer);
    act();
  }, 20);
};`,
  'kill-process.cjs': `const child = require('node:child_process').spawn(process.execPath, ['child.cjs'], { stdio: 'pipe' });
child.on('exit', (...end) => console.log('exit', ...end));
child.on('close', (...end) => console.log('close', ...end));
require('./when.cjs')(() => console.log(child.kill(process.argv[3])));`,
  'kill-thread.cjs': `const worker = new (require('node:worker_threads').Worker)('./thread.cjs', { workerData: {} });
worker.on('error', (error) => console.log('error', error.message));
worker.on('exit', (code) => console.log('exit', code));
require('./when.cjs')(() => worker.terminate().then((code) => console.log('terminated', code)));`,
  'exit-process.cjs': `require('node:child_process').spawn(process.execPath, ['child.cjs'], { stdio: 'pipe' });
require('./when.cjs')(() => { console.log('leaving'); process.exit(7); });`,
  'exit-thread.cjs': `new (require('node:worker_threads').Worker)('./thread.cjs', { workerData: {} });
require('./when.cjs')(() => { console.log('leaving'); process.exit(7); });`,
  'fail-process.cjs': `const child = require('node:child_process').spawn(process.execPath, ['child.cjs'], { stdio: 'pipe' });
let text = '';
child.stderr.on('data', (chunk) => { text += chunk; });
child.on('close', (...end) => console.log('close', ...end, text));`,
  'fail-thread.cjs': `const worker = new (require('node:worker_threads').Worker)('./thread.cjs', { workerData: {} });
worker.on('error', (error) => console.log('error', error.message));
worker.on('exit', (code) => console.log('exit', code));`,
};

/** Not Node's (0 and 0): backlog/runtime-js/worker-threads-terminate-before-start. */
const ENDS: Readonly<Record<string, { exit: number; out: string }>> = {
  'kill-thread.cjs': { exit: 0, out: 'exit 1\nterminated 1\n' },
};

type Kernel = 'late' | 'never' | 'missing' | 'cut';

/** Holds or refuses what the `nth` kernel Worker from now loads after its entry. */
function kernelGate() {
  let mode: Kernel | undefined;
  let before = 0;
  let open: () => void = () => {};
  let opened = Promise.resolve();
  let reach: () => void = () => {};
  let reached = Promise.resolve();
  return {
    arm(next: Kernel, nth: number) {
      mode = next;
      before = nth;
      opened = new Promise((resolve) => {
        open = resolve;
      });
      reached = new Promise((resolve) => {
        reach = resolve;
      });
    },
    /** Settles once the armed Worker asked for the kernel. */
    reached: () => reached,
    release: () => open(),
    disarm() {
      mode = undefined;
      open();
    },
    async before(route: Route, name: string): Promise<boolean> {
      if (name === 'kernel-worker.js') {
        before -= 1;
        return false;
      }
      if (mode === undefined || before > 0 || !name.endsWith('.js')) return false;
      reach();
      if (mode === 'missing') await route.fulfill({ status: 404 });
      else if (mode === 'cut') await route.abort('connectionreset');
      else {
        const unanswered = mode === 'never';
        await opened;
        if (!unanswered) return false;
        await route.abort().catch(() => {});
      }
      return true;
    },
  };
}

async function run(page: Page, line: string): Promise<{ exit: number | null; out: string }> {
  const result = await runOwnerCommand(page, line, 30_000);
  const out = stripVTControlCharacters(result.out).replaceAll('\r\n', '\n');
  expect(result.timedOut, `${line}: ${out}`).toBe(false);
  return { exit: result.exit, out };
}

function node(dir: string, args: readonly string[]): { exit: number; out: string } {
  // Playwright asks its children for color.
  const env = { ...process.env, FORCE_COLOR: undefined, NODE_OPTIONS: undefined };
  try {
    return {
      exit: 0,
      out: execFileSync(process.execPath, args, { cwd: dir, encoding: 'utf8', env }),
    };
  } catch (error) {
    const { status, stdout } = error as { status: number; stdout: string };
    return { exit: status, out: stdout };
  }
}

test('what a parent does before the kernel is loaded ends as in Node, for a process and a thread', async ({
  page,
}) => {
  test.setTimeout(300_000);
  expect(process.version).toBe('v24.16.0');
  const gate = kernelGate();
  const workerAssets = await servePublishedAssets(page, gate.before);
  const dir = mkdtempSync(join(tmpdir(), 'kernel-start-'));
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(dir, name), text);
  writeFileSync(join(dir, 'go'), '');
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'kernel-worker-start',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    workerAssets,
  });
  try {
    for (const [name, text] of Object.entries(FILES))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const idle = page.workers().length;
    const rows: readonly (readonly [Kernel, ...string[]])[] = [
      ['late', 'late-process.cjs'],
      ['late', 'late-thread.cjs'],
      ...['at-once', 'while-loading'].flatMap(
        (when) =>
          [
            ['never', 'kill-process.cjs', when, 'SIGTERM'],
            ['never', 'kill-process.cjs', when, 'SIGKILL'],
            ['never', 'kill-thread.cjs', when],
            ['never', 'exit-process.cjs', when],
            ['never', 'exit-thread.cjs', when],
          ] as const,
      ),
    ];
    for (const [mode, ...args] of rows) {
      await test.step(`${mode}: ${args.join(' ')}`, async () => {
        // The program's own Worker is the first, its child the second.
        gate.arm(mode, 2);
        const running = run(page, `node ${args.join(' ')}`);
        if (args[1] !== 'at-once') {
          const early = await Promise.race([running, gate.reached()]);
          expect(early, 'the program ended before its child asked for the kernel').toBeUndefined();
          if (mode === 'late') gate.release();
          else await writeOwnerFile(page, '/scratch/go', '');
        }
        const got = await running;
        gate.disarm();
        if (args[1] === 'while-loading') await removeOwnerPath(page, '/scratch/go');
        expect.soft(got, args.join(' ')).toEqual(ENDS[args[0] ?? ''] ?? node(dir, args));
        await expect
          .poll(() => page.workers().length, { message: args.join(' '), timeout: 10_000 })
          .toBe(idle);
      });
    }
    for (const mode of ['missing', 'cut'] as const) {
      await test.step(mode, async () => {
        const reason = 'Uncaught TypeError: Failed to fetch dynamically imported module: http';
        // A thread ended by its Worker's own error reports it on stderr, whatever the error was.
        gate.arm(mode, 2);
        const child = await run(page, 'node fail-process.cjs');
        gate.arm(mode, 2);
        const thread = await run(page, 'node fail-thread.cjs');
        gate.disarm();
        expect.soft(child.out).toContain(`close 1 null ${reason}`);
        expect.soft(thread.out).toMatch(new RegExp(`^${reason}.*\\nexit 1\\n$`, 'u'));
      });
    }
  } finally {
    gate.disarm();
    await closeOwner(page);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('messages posted before the kernel is loaded reach it once, in order, with their ports', async ({
  page,
}) => {
  let answer: () => void = () => {};
  const asked = new Promise<void>((resolve) => {
    answer = resolve;
  });
  let kernelRequests = 0;
  // In the kernel's place: a listener that reports what the entry hands over.
  const { workers } = await servePublishedAssets(page, async (route, name) => {
    if (name === 'kernel-worker.js') return false;
    kernelRequests += 1;
    await asked;
    await route.fulfill({
      contentType: 'text/javascript',
      body: `addEventListener('message', ({ data, ports }) => {
        ports[0]?.postMessage('through port');
        postMessage([data, ports.length]);
      });`,
      headers: {
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
    return true;
  });
  await gotoHarness(page);
  await page.evaluate((url) => {
    const scope = globalThis as unknown as { worker: Worker; seen: unknown[] };
    scope.seen = [];
    scope.worker = new Worker(url, { type: 'module' });
    scope.worker.onmessage = ({ data }) => scope.seen.push(data);
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = ({ data }) => scope.seen.push(data);
    scope.worker.postMessage('first');
    scope.worker.postMessage({ second: true }, [port2]);
  }, workers.kernel);
  await expect.poll(() => kernelRequests).toBe(1);
  await page.evaluate(() => (globalThis as unknown as { worker: Worker }).worker.postMessage(3));
  answer();
  const seen = () => page.evaluate(() => (globalThis as unknown as { seen: unknown[] }).seen);
  await expect.poll(async () => (await seen()).length).toBe(4);
  await page.evaluate(() =>
    (globalThis as unknown as { worker: Worker }).worker.postMessage('after'),
  );
  await expect.poll(async () => (await seen()).length).toBe(5);
  expect((await seen()).filter((value) => value !== 'through port')).toEqual([
    ['first', 0],
    [{ second: true }, 1],
    [3, 0],
    ['after', 0],
  ]);
});
