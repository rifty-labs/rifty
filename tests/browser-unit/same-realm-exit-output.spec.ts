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
  'kill-term': `${SAY} process.kill(process.pid);`,
  'really-exit': `${SAY} process.reallyExit(5);`,
  'write-sync':
    "require('fs').writeSync(1, 'pre\\n'); require('fs').writeSync(2, 'perr\\n'); process.exit(0);",
  '64KiB': "process.stdout.write('x'.repeat(65535) + 'y'); process.exit(0);",
  timeout0: `${SAY} setTimeout(() => process.exit(0), 0);`,
  timer: `setTimeout(() => { ${SAY} process.exit(0); }, 20);`,
  'no-exit': SAY,
  'one-file':
    "console.log('o1'); console.error('o2'); console.log('o3'); process.nextTick(() => { console.error('one'); console.log('two'); process.exit(0); });",
  // Its writes keep their order: on main the tick's line came first, and `o3` ahead of `o1`.
  'tick-order': "console.log('o1'); process.nextTick(() => console.log('tick'));",
  'ipc-output':
    "console.log('o1'); process.send('m1'); console.log('o2'); process.send('m2', () => { console.log('o3'); process.disconnect(); });",
  // Node's documented default `maxBuffer`, 1024 * 1024: one byte over, and exactly it.
  'over-max': "process.stdout.write('x'.repeat(1024 * 1024) + 'y', () => process.exit(0));",
  'at-max': "process.stdout.write('x'.repeat(1024 * 1024 - 1) + 'y', () => process.exit(0));",
  // Ends by itself: all of it reaches the parent in Node too.
  'over-max-no-exit': "process.stdout.write('x'.repeat(4 * 1024 * 1024));",
  'long-out': "process.stdout.write('12345'); process.exit(0);",
  'long-err': "process.stderr.write('12345'); process.exit(0);",
  'tick-exit':
    "console.log('o1'); process.nextTick(() => { console.log('o2'); process.exit(0); });",
  'nested-inherit':
    "console.log('p1'); require('child_process').spawn('node', ['tick-exit.js'], { stdio: 'inherit' }).on('close', () => console.log('p2'));",
  'nested-pipe':
    "console.log('p1'); const c = require('child_process').spawn('node', ['tick-exit.js']); c.stdout.pipe(process.stdout, { end: false }); c.on('close', () => console.log('p2'));",
  loop: "console.log('pre'); setInterval(() => process.stdout.write('x'), 1);",
  one: "console.log('one'); process.exit(0);",
  two: "console.log('two'); process.exit(0);",
  // Ends before its child's output reaches it: nothing of it is read by a dead parent.
  'ends-first':
    "const c = require('child_process').spawn('node', ['sync.js']); c.stdout.on('data', (d) => console.log('got ' + d)); process.exit(0);",
  nested:
    "require('child_process').execFile('node', ['sync.js'], (e, out, err) => { console.log('got ' + out + err); process.exit(0); });",
};
// A parent of the same realm whose reader throws, with and without a handler, or exits: that process answers for it.
const ACTS = {
  throw: "throw new Error('boom');",
  handled: "throw new Error('boom');",
  exit: 'process.exit(6);',
};
const READS = ['sync', 'timer'].flatMap((child) =>
  ['stdout', 'stderr'].flatMap((stream) =>
    Object.keys(ACTS).map((act) => `reads-${child}-${stream}-${act}`),
  ),
);
for (const name of READS) {
  const [, child, stream, act] = name.split('-') as [string, string, string, keyof typeof ACTS];
  const handler =
    "process.on('uncaughtException', (e) => { console.log('got ' + e.message); process.exit(4); });";
  PROGRAMS[name] =
    `${act === 'handled' ? handler : ''} const c = require('child_process').spawn('node', ['${child}.js']); c.${stream}.once('data', () => { ${ACTS[act]} }); c.on('close', () => console.log('got close'));`;
}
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
  'kill-term',
  'really-exit',
  'write-sync',
  '64KiB',
  'nested',
];

const PARENT = `
const cp = require('child_process');
// Known lines: an error report's own lines differ by host (same-realm-child-entry-wrapper).
const lines = (s) => s.split('\\n').filter((l) => /^(pre|perr|in-exit|late|Error: boom|one|two|o1|o2|o3|p1|p2|tick|got .*)$/.test(l)).join('|');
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
const over = (name) => new Promise((done) => {
  const c = cp.execFile('node', [name + '.js'], { maxBuffer: 3 }, (e, out, err) =>
    done([e.name, e.code, e.message, e.cmd, Object.keys(e).sort(), out, err, c.killed]));
});
const rows = {
  ...Object.fromEntries(${JSON.stringify(EARLY)}.flatMap((name) => ['execFile', 'spawn', 'fork'].map((how) => [how + ' ' + name, () => launch(how, name)]))),
  'spawn timeout0': () => launch('spawn', 'timeout0'),
  'spawn no-exit': () => launch('spawn', 'no-exit'),
  'spawn tick-order': () => launch('spawn', 'tick-order'),
  'fork tick-order': () => launch('fork', 'tick-order'),
  'execFile tick-order': () => launch('execFile', 'tick-order'),
  // Each message arrives too, in order; against the output their order is the OS's.
  'fork ipc-output': () => new Promise((done) => {
    const c = cp.fork('./ipc-output.js', [], { silent: true });
    let out = '';
    const messages = [];
    c.stdout.on('data', (d) => { out += d; });
    c.on('message', (m) => messages.push(m));
    c.on('close', (code) => done([code, lines(out), messages.join()]));
  }),
  // Busy while the output waits for its turn: it comes once the parent is free.
  'busy parent': () => {
    const child = launch('spawn', 'next-tick');
    for (const t = Date.now(); Date.now() - t < 100; );
    return child;
  },
  'spawn ends-first': () => launch('spawn', 'ends-first'),
  'execFile over-max': () => launch('execFile', 'over-max'),
  'execFile at-max': () => launch('execFile', 'at-max'),
  'execFile over-max-no-exit': () => launch('execFile', 'over-max-no-exit'),
  // One stream each: over on both, the one read first is the OS's choice.
  'execFile maxBuffer 3, stdout': () => over('long-out'),
  'execFile maxBuffer 3, stderr': () => over('long-err'),
  ...Object.fromEntries(${JSON.stringify(READS)}.map((name) => [name, () => launch('spawn', name)])),
  'both streams into one file': () => new Promise((done) => {
    const fs = require('fs'), fd = fs.openSync('both.txt', 'w');
    cp.spawn('node', ['one-file.js'], { stdio: ['ignore', fd, fd] }).on('close', (code) => {
      fs.closeSync(fd);
      done([code, lines(fs.readFileSync('both.txt', 'utf8'))]);
    });
  }),
  'nested inherit': () => launch('spawn', 'nested-inherit'),
  'nested pipe': () => launch('spawn', 'nested-pipe'),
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

// Known divergences, each with Node's answer beside rifty's: none is «right as it is».
// A row red on rifty's side: it became Node's → move it to PROGRAMS, drop it from compat `process.md`;
// it became a third answer → a regression. Red on Node's side: the row's premise is gone, measure again.
const DIVERGE: Record<string, { node: string | RegExp; rifty: string }> = {
  // B45: the signal. Its output arrives.
  'process.abort': {
    node: '[null,"SIGABRT","pre","perr"]',
    rifty: '[1,null,"pre","perr"]',
  },
  // The report arrives, in rifty's words (Node: `Error: Cannot find module '<path>'`).
  'absent file': { node: '[1,"","Cannot find module"]', rifty: '[1,"","VfsError: ENOENT"]' },
  // Written before `exit()`: Node drops what its pipe has not taken, a length that varies; rifty gives all.
  'exit after 4 MiB': { node: '[0,"in order","cut"]', rifty: '[0,"in order","whole"]' },
  // Short ones: only «a prefix, in order» is Node's. Cut in 299 of 300 runs here, in 39 of 100 beside another child.
  'exit after 3000 writes': {
    node: /^\[0,"in order","(?:cut|whole)"\]$/u,
    rifty: '[0,"in order","whole"]',
  },
  // So what Node cut below the default `maxBuffer` is over it here, as `over-max-no-exit` is in both.
  'execFile, exit after 4 MiB': {
    node: '[null,"in order","cut"]',
    rifty: '["ERR_CHILD_PROCESS_STDIO_MAXBUFFER","in order","cut"]',
  },
};
const DIVERGING = {
  aborts: `${SAY} process.abort();`,
  large: "process.stdout.write('x'.repeat(4 * 1024 * 1024)); process.exit(0);",
  small: "for (let i = 0; i < 3000; i++) process.stdout.write(i + '\\n'); process.exit(0);",
};
const DIVERGE_PARENT = `
const cp = require('child_process');
const line = (s) => s.split('\\n').filter((l) => l === 'pre' || l === 'perr').join('|');
const ended = (c) => new Promise((done) => {
  let out = '', err = ''; const errors = [];
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.on('error', (e) => errors.push(e.name + ' ' + e.code));
  c.on('close', (code, signal) => done([code, signal, line(out), line(err), ...errors]));
});
const LARGE = 'x'.repeat(4 * 1024 * 1024), SMALL = Array.from({ length: 3000 }, (_, i) => i + '\\n').join('');
const part = (got, whole) => [whole.startsWith(got) && got !== '' ? 'in order' : 'broken', got.length === whole.length ? 'whole' : 'cut'];
const exits = (name, whole) => () => new Promise((done) => {
  const c = cp.spawn('node', [name + '.js']);
  let out = '';
  c.stdout.on('data', (d) => { out += d; });
  c.on('close', (code) => done([code, ...part(out, whole)]));
});
const rows = {
  'process.abort': () => ended(cp.spawn('node', ['aborts.js'])),
  'absent file': () => new Promise((done) => {
    cp.execFile('node', ['absent.js'], (e, out, err) =>
      done([e.code, out, /Cannot find module|VfsError: ENOENT/.exec(err)?.[0]]));
  }),
  'exit after 4 MiB': exits('large', LARGE),
  'exit after 3000 writes': exits('small', SMALL),
  'execFile, exit after 4 MiB': () => new Promise((done) => {
    cp.execFile('node', ['large.js'], (e, out) => done([e && e.code, ...part(out, LARGE)]));
  }),
};
(async () => {
  for (const [row, run] of Object.entries(rows)) console.log('ROW ' + JSON.stringify([row, JSON.stringify(await run())]));
  console.log('END');
})();
`;

test('where the end of a same-realm child is known not to be as Node gives it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, DIVERGING, DIVERGE_PARENT);
  const side = (name: 'node' | 'rifty') =>
    Object.fromEntries(
      Object.entries(DIVERGE).map(([row, { [name]: answer }]) => [
        row,
        typeof answer === 'string' ? answer : expect.stringMatching(answer),
      ]),
    );
  expect(node).toEqual(side('node'));
  expect(rifty).toEqual(side('rifty'));
});

// One property, backlog `same-realm-child-body-starts-at-spawn` (B50), known and not right: the body of a
// same-realm child runs right after `spawn`, ahead of its parent's ticks and promise jobs. A child ended before
// Node would have started the program has run, and what it printed arrives. On `main` it ran in the same cells;
// its output was lost in 67 of them, which looked like Node's answer.
// A row red as `no body`: the body starts later now → B50 is (partly) done: make these rows equal to Node, drop
// the property from compat `process.md`. Red with another status, signal or error: a regression.
const HOW = ['kill', 'SIGINT', 'SIGKILL', 'process.kill', 'abort'];
const WHEN = ['now', 'tick', 'job', 'microtask', 'spawn', 'immediate', 'timeout0', '5ms'];
const FORMS = [
  ...HOW.flatMap((how) => WHEN.map((when) => `${how} ${when}`)),
  'aborted before',
  'timeout 1',
];
const ENDS = ['spawn', 'fork', 'execFile'].flatMap((start) =>
  FORMS.map((form) => `${start}: ${form}`),
);
// These two reach the child ahead of its body, on `main` too.
const NO_BODY = ['process.kill now', 'abort now'];
// `execFile` lets go of the pipes at its signal's `AbortError`, ahead of the output.
const LET_GO = ['abort tick', 'abort job', 'abort microtask', 'abort spawn', 'aborted before'];
const childOf = (row: string): string => {
  const [start, form] = row.split(': ') as [string, string];
  if (NO_BODY.includes(form)) return ',,no body';
  return start === 'execFile' && LET_GO.includes(form) ? ',,body ran' : 'pre,perr,body ran';
};
const ENDED = {
  marks:
    "require('fs').writeFileSync(process.argv[2], ''); console.log('pre'); console.error('perr'); setTimeout(() => {}, 1000);",
};
const ENDED_PARENT = `
const cp = require('child_process'), fs = require('fs');
const how = {
  kill: (c) => c.kill(), SIGINT: (c) => c.kill('SIGINT'), SIGKILL: (c) => c.kill('SIGKILL'),
  'process.kill': (c) => process.kill(c.pid), abort: (c, abort) => abort.abort(),
};
const when = {
  now: (f) => f(), tick: (f) => process.nextTick(f), job: (f) => Promise.resolve().then(f), microtask: (f) => queueMicrotask(f),
  spawn: (f, c) => c.on('spawn', f), immediate: (f) => setImmediate(f), timeout0: (f) => setTimeout(f, 0), '5ms': (f) => setTimeout(f, 5),
};
const line = (s) => s.split('\\n').filter((l) => l === 'pre' || l === 'perr').join('|');
const start = {
  spawn: (mark, options) => cp.spawn('node', ['marks.js', mark], options),
  fork: (mark, options) => cp.fork('./marks.js', [mark], { ...options, silent: true }),
  execFile: (mark, options) => cp.execFile('node', ['marks.js', mark], options, () => {}),
};
const ask = (row) => new Promise((done) => {
  const [starter, form] = row.split(': '), [by, at] = form.split(' ');
  const mark = 'mark-' + row.replace(/\\W+/g, '-'), abort = new AbortController();
  if (form === 'aborted before') abort.abort();
  const c = start[starter](mark, { signal: abort.signal, timeout: form === 'timeout 1' ? 1 : undefined });
  let out = '', err = '', error = '';
  c.stdout.on('data', (d) => { out += d; });
  c.stderr.on('data', (d) => { err += d; });
  c.on('error', (e) => { error += e.name + ' ' + e.code; });
  c.on('close', (code, signal) => done({
    end: [code, signal, error].join(),
    child: [line(out), line(err), fs.existsSync(mark) ? 'body ran' : 'no body'].join(),
  }));
  if (how[by]) when[at](() => how[by](c, abort), c);
});
(async () => {
  for (const row of ${JSON.stringify(ENDS)}) console.log('ROW ' + JSON.stringify([row, JSON.stringify(await ask(row))]));
  console.log('END');
})();
`;

test('a same-realm child its parent ends early has run its body by then, and its output arrives', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, ENDED, ENDED_PARENT);
  const part = (answers: Answers, name: 'end' | 'child') =>
    Object.fromEntries(
      Object.entries(answers).map(([row, answer]) => [
        row,
        (JSON.parse(answer) as { end: string; child: string })[name],
      ]),
    );
  expect(Object.keys(node)).toEqual(ENDS);
  // Status, signal and `AbortError`: Node's in all 126.
  expect(part(rifty, 'end')).toEqual(part(node, 'end'));
  expect(part(node, 'child')).toEqual(Object.fromEntries(ENDS.map((row) => [row, ',,no body'])));
  // Where the body has not run, all of it is Node's; elsewhere the body's output is there, whole.
  expect(part(rifty, 'child')).toEqual(Object.fromEntries(ENDS.map((row) => [row, childOf(row)])));
});
