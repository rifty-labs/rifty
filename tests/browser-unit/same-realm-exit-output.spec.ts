import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type Page, expect, test } from '@playwright/test';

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
    console.log('ROW ' + JSON.stringify([row, JSON.stringify(seen)]));
  }
  console.log('END');
})();
`;

type Answers = Record<string, string>;
const answersOf = (stdout: string): Answers =>
  Object.fromEntries(
    stdout
      .split('\n')
      .filter((line) => line.startsWith('ROW '))
      .map((line) => JSON.parse(line.slice(4)) as [string, string]),
  );

/** The same parent program in Node and in the Worker of a `createSandbox` without a toolchain. */
async function bothSides(
  page: Page,
  programs: Record<string, string>,
  parent: string,
): Promise<{ node: Answers; rifty: Answers }> {
  const dir = mkdtempSync(join(tmpdir(), 'same-realm-exit-output-'));
  let node: string;
  try {
    for (const [name, body] of Object.entries(programs))
      writeFileSync(join(dir, `${name}.js`), body);
    writeFileSync(join(dir, 'parent.js'), parent);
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
    { root: repoRoot, programs, parent },
  );
  return { node: answersOf(node), rifty: answersOf(rifty) };
}

test("a same-realm child's output before its end reaches its parent, as Node's", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, PROGRAMS, PARENT);
  expect(Object.keys(node).length).toBeGreaterThan(50);
  expect(rifty).toEqual(node);
});

// What a parent gives its child beside the child's own output that waits for the parent's turn: that
// output is the only thing kept in order. Ordered behind it, the rest of a write over the pipe's
// capacity never reached a child that had printed: it read 146,176 bytes and waited for ever.
const SIZES = [1, 64 * 1024, 146_176, 300_000, 4 * 1024 * 1024];
const GIVEN = ['end', 'open', 'pipe', 'ipc'];
const SAID = { stdout: "console.log('said');", stderr: "console.error('said');" };
const readerOf = (said: string, given: string, size: number): string => {
  if (given === 'ipc')
    return `${said} process.on('message', (m) => { console.log('n' + m.length); process.disconnect(); });`;
  // An open stdin: the child ends by itself once it has all.
  const all =
    given === 'open' ? `if (n === ${size}) { console.log('n' + n); process.exit(0); }` : '';
  return `${said} let n = 0; process.stdin.on('data', (b) => { n += b.length; ${all} }); process.stdin.on('end', () => console.log('n' + n));`;
};
const READERS = Object.fromEntries(
  Object.entries(SAID).flatMap(([stream, said]) =>
    GIVEN.flatMap((given) =>
      SIZES.map((size) => [`${stream}-${given}-${size}`, readerOf(said, given, size)]),
    ),
  ),
);
const INPUT_PARENT = `
const cp = require('child_process'), { Readable } = require('stream');
const bytes = (n) => Buffer.alloc(n, 'z');
const pieces = function* (n) { for (let i = 0; i < n; i += 65536) yield bytes(Math.min(65536, n - i)); };
const give = {
  end: (c, n) => { c.stdin.write(bytes(n)); c.stdin.end(); },
  open: (c, n) => { c.stdin.write(bytes(n)); },
  pipe: (c, n) => { Readable.from(pieces(n), { objectMode: false }).pipe(c.stdin); },
  ipc: (c, n) => { c.send('z'.repeat(n)); },
};
const when = { now: (c, f) => f(), spawn: (c, f) => c.once('spawn', f), '3ms': (c, f) => setTimeout(f, 3) };
const ask = (name, moment) => new Promise((done) => {
  const [, given, size] = name.split('-');
  const c = given === 'ipc' ? cp.fork('./' + name + '.js', [], { silent: true }) : cp.spawn('node', [name + '.js']);
  let out = '', err = '', stuck = '';
  // Node answers in tens of ms; a child that waits for ever is ended here.
  const t = setTimeout(() => { stuck = 'STUCK '; c.kill('SIGKILL'); }, 20000);
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.stdin.on('error', (e) => { err += e.code; });
  when[moment](c, () => give[given](c, Number(size)));
  c.on('close', (code) => { clearTimeout(t); done(stuck + JSON.stringify([code, out, err])); });
});
(async () => {
  const cells = ${JSON.stringify(Object.keys(READERS))}.flatMap((name) => Object.keys(when).map((moment) => [name, moment]));
  // Side by side: a stuck cell costs its own time only.
  const lane = async () => {
    for (let cell; (cell = cells.shift()); )
      console.log('ROW ' + JSON.stringify([cell.join(' '), await ask(...cell)]));
  };
  await Promise.all([lane(), lane(), lane(), lane()]);
  console.log('END');
})();
`;

test('what a parent gives a same-realm child that has printed reaches it whole', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, READERS, INPUT_PARENT);
  expect(Object.keys(node)).toHaveLength(120);
  expect(rifty).toEqual(node);
});
