import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/u, '');

// A `node` child in the realm of its parent, in the Worker of a `createSandbox` without a toolchain (B44):
// what it wrote before it ended reaches the parent whole, ahead of 'close'. Not seen by the parity runner:
// a Node host has no turn to wait behind (`child_process/same-realm-exit-output`).
const SAY = "console.log('pre'); console.error('perr');";
const PROGRAMS: Record<string, string> = {
  sync: `${SAY} process.exit(0);`,
  'write-cb': "process.stdout.write('pre\\n', () => process.exit(0));",
  'promise-job': `${SAY} Promise.resolve().then(() => process.exit(0));`,
  'after-await': `${SAY} (async () => { await null; process.exit(0); })();`,
  'next-tick': `${SAY} process.nextTick(() => process.exit(0));`,
  exit42: `${SAY} process.exit(42);`,
  'exit-listener': `process.on('exit', () => console.log('in-exit')); ${SAY} process.exit(0);`,
  'late-after-exit': `process.on('exit', () => setTimeout(() => console.log('late'), 0)); ${SAY} process.exit(0);`,
  throw: `${SAY} throw new Error('boom');`,
  'throw-in-tick': `${SAY} process.nextTick(() => { throw new Error('boom'); });`,
  'exit-in-handler': `process.on('uncaughtException', () => process.exit(7)); ${SAY} throw new Error('boom');`,
  'kill-self': `${SAY} process.kill(process.pid, 'SIGKILL');`,
  'write-sync':
    "require('fs').writeSync(1, 'pre\\n'); require('fs').writeSync(2, 'perr\\n'); process.exit(0);",
  '64KiB': "process.stdout.write('x'.repeat(65535) + 'y'); process.exit(0);",
  timeout0: `${SAY} setTimeout(() => process.exit(0), 0);`,
  'no-exit': SAY,
  // Its writes keep their order: on main the tick's line came first, and `o3` ahead of `o1`.
  'tick-order': "console.log('o1'); process.nextTick(() => console.log('tick'));",
  'ipc-output':
    "console.log('o1'); process.send('m1'); console.log('o2'); process.send('m2', () => { console.log('o3'); process.disconnect(); });",
  // Node's documented default `maxBuffer`, 1024 * 1024: one byte over, and exactly it.
  'over-max': "process.stdout.write('x'.repeat(1024 * 1024) + 'y', () => process.exit(0));",
  'at-max': "process.stdout.write('x'.repeat(1024 * 1024 - 1) + 'y', () => process.exit(0));",
  loop: "console.log('pre'); setInterval(() => process.stdout.write('x'), 1);",
  one: "console.log('one'); process.exit(0);",
  two: "console.log('two'); process.exit(0);",
  // Ends before its child's output reaches it: nothing of it is read by a dead parent.
  'ends-first':
    "const c = require('child_process').spawn('node', ['sync.js']); c.stdout.on('data', (d) => console.log('got ' + d)); process.exit(0);",
  nested:
    "require('child_process').execFile('node', ['sync.js'], (e, out, err) => { console.log('got ' + out + err); process.exit(0); });",
};
const EARLY = [
  'sync',
  'write-cb',
  'promise-job',
  'after-await',
  'next-tick',
  'exit42',
  'exit-listener',
  'late-after-exit',
  'throw',
  'throw-in-tick',
  'exit-in-handler',
  'kill-self',
  'write-sync',
  '64KiB',
  'nested',
];

const PARENT = `
const cp = require('child_process');
// Known lines: an error report's own lines differ by host (same-realm-child-entry-wrapper).
const lines = (s) => s.split('\\n').filter((l) => /^(pre|perr|in-exit|late|Error: boom|one|two|o1|o2|o3|tick|got .*)$/.test(l)).join('|');
const text = (s) => (s.length > 64 ? s.length + ':' + s.slice(-2) : lines(s));
const launch = (how, name, opts = {}) => new Promise((done) => {
  const f = name + '.js';
  if (how === 'execFile')
    return cp.execFile('node', [f], opts, (e, out, err) => done([e ? e.code : 0, e ? e.signal : null, text(out), lines(err)]));
  const c = how === 'spawn' ? cp.spawn('node', [f]) : cp.fork('./' + f, [], { silent: true });
  let out = '', err = '', exited = false, ends = 0;
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.stdout.on('end', () => ends++);
  c.stderr.on('end', () => ends++);
  c.on('exit', () => { exited = true; });
  // 'exit' and both ends ahead of 'close'; their order among them is the OS's.
  c.on('close', (code, signal) => done([code, signal, text(out), lines(err), exited && ends === 2]));
});
const rows = {
  ...Object.fromEntries(${JSON.stringify(EARLY)}.flatMap((name) => ['execFile', 'spawn', 'fork'].map((how) => [how + ' ' + name, () => launch(how, name)]))),
  'spawn timeout0': () => launch('spawn', 'timeout0'),
  'spawn no-exit': () => launch('spawn', 'no-exit'),
  'spawn tick-order': () => launch('spawn', 'tick-order'),
  'fork tick-order': () => launch('fork', 'tick-order'),
  'execFile tick-order': () => launch('execFile', 'tick-order'),
  'fork ipc-output': () => launch('fork', 'ipc-output'),
  // Busy while the output waits for its turn: it comes once the parent is free.
  'busy parent': () => {
    const child = launch('spawn', 'next-tick');
    for (const t = Date.now(); Date.now() - t < 100; );
    return child;
  },
  'spawn ends-first': () => launch('spawn', 'ends-first'),
  'execFile over-max': () => launch('execFile', 'over-max'),
  'execFile at-max': () => launch('execFile', 'at-max'),
  'execFile maxBuffer 3': () => launch('execFile', 'sync', { maxBuffer: 3 }),
  'two at once': () => Promise.all([launch('spawn', 'one'), launch('execFile', 'two')]),
  'stdout destroyed': () => new Promise((done) => {
    const c = cp.spawn('node', ['sync.js']);
    c.stdout.destroy();
    let err = '';
    c.stderr.on('data', (d) => { err += d; });
    c.on('close', (code, signal) => done([code, signal, lines(err)]));
  }),
  'listener removed': () => new Promise((done) => {
    const c = cp.spawn('node', ['sync.js']);
    let out = '';
    const read = (d) => { out += d; };
    c.stdout.on('data', read);
    c.stdout.off('data', read);
    c.on('close', (code) => done([code, out, c.stdout.readableEnded]));
  }),
  'killed while writing': () => new Promise((done) => {
    const c = cp.spawn('node', ['loop.js']);
    let out = '';
    c.stdout.on('data', (d) => { if (!out) c.kill('SIGKILL'); out += d; });
    c.on('close', (code, signal) => done([code, signal, out.startsWith('pre\\n')]));
  }),
};
(async () => {
  for (const [row, run] of Object.entries(rows)) {
    const seen = {};
    for (let i = 0; i < 3; i++) {
      const answer = JSON.stringify(await run());
      seen[answer] = (seen[answer] ?? 0) + 1;
    }
    console.log(row, JSON.stringify(seen));
  }
  console.log('END');
})();
`;

test("a same-realm child's output before its end reaches its parent, as Node's", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const dir = mkdtempSync(join(tmpdir(), 'same-realm-exit-output-'));
  let node: string;
  try {
    for (const [name, body] of Object.entries(PROGRAMS))
      writeFileSync(join(dir, `${name}.js`), body);
    writeFileSync(join(dir, 'parent.js'), PARENT);
    node = spawnSync(process.execPath, ['parent.js'], { cwd: dir, encoding: 'utf8' }).stdout;
  } finally {
    rmSync(dir, { recursive: true });
  }
  expect(node).toContain('END\n');

  await page.goto('/unit-harness.html');
  const rifty = await page.evaluate(
    async ({ root, programs, parent }) => {
      const host = (await import(
        /* @vite-ignore */ `/@fs${root}/packages/runtime-js/src/host.ts`
      )) as {
        spawnRuntime(options: { readonly workerUrl: string }): {
          readonly fs: { writeFile(path: string, data: string): Promise<void> };
          eval(code: string, options?: { readonly cwd?: string }): Promise<unknown>;
          on(handler: (event: { type: string; chunk?: string }) => void): () => void;
          dispose(): void;
        };
      };
      const runtime = host.spawnRuntime({
        workerUrl: `/@fs${root}/packages/runtime-js/src/worker-entry.ts`,
      });
      try {
        let out = '';
        const done = new Promise<string>((resolve) => {
          runtime.on((event) => {
            if (event.type !== 'stdout') return;
            out += event.chunk ?? '';
            if (out.includes('END\n')) resolve(out);
          });
        });
        for (const [name, body] of Object.entries(programs))
          await runtime.fs.writeFile(`/${name}.js`, body);
        await runtime.eval(`${parent}void 0`, { cwd: '/' });
        return await done;
      } finally {
        runtime.dispose();
      }
    },
    { root: repoRoot, programs: PROGRAMS, parent: PARENT },
  );
  expect(rifty).toBe(node);
});
