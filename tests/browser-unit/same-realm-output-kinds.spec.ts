import { expect, test } from '@playwright/test';
import {
  OUTPUT_KINDS,
  type OutputKind,
} from '../../packages/runtime-js/src/builtins/child_process-output-kind.ts';
import { type Answers, bothSides } from './fixtures/same-realm-parent.ts';

// Where a same-realm child's output goes, and who is its parent (B44): `same-realm-exit-output.spec.ts` asks of a
// pipe the root program reads. Each answer is Node's.

/** Every kind rifty tells apart, by the ways a program makes one: a kind without a row here is red. */
const SWEPT: Record<OutputKind, readonly string[]> = {
  pipe: ['pipe'],
  fd: [
    'inherit to a pipe',
    'process.stdout to a pipe',
    'fd 1 to a pipe',
    'a pipe 2 above',
    'a pipe 3 above',
    "the root's own output",
    "the root's own output, 1 between",
    "the root's own output, 2 between",
  ],
  stream: ["another child's stdin"],
  file: [
    'file fd',
    'file fd for both',
    'fs.WriteStream',
    'inherit to a file',
    'process.stdout to a file',
    'fd 1 to a file',
    'a file 2 above',
    'a file 3 above',
    'an unlinked file',
    'an unlinked file 2 above',
    'a renamed file 1 above',
    "a nested parent's own file",
    "a nested parent's file, opened after another child",
  ],
  ignore: ['ignore'],
  // No way to one on this host: a file without a path, or behind another child, is told to be one. By name in
  // `child_process-output-kind.test.ts`: unordered, in a turn of the parent's, as on `main`.
  unknown: [],
};

const WRITE = {
  writeSync: "fs.writeSync(1, 'A');",
  write: "process.stdout.write('A');",
  log: "console.log('A');",
};
const WHEN = {
  body: (run: string) => run,
  tick: (run: string) => `process.nextTick(() => { ${run} });`,
  await: (run: string) => `(async () => { await null; ${run} })();`,
};
const BEFORE = {
  nothing: '',
  stderr: "process.stderr.write('e');",
  stdout: "process.stdout.write('b');",
};
const END = { ends: '', exit: 'process.exit(0);' };
const keys = <T extends object>(of: T) => Object.keys(of) as (keyof T & string)[];

/** The child. `seen`: what it finds in its output's file with its next line, left beside it. */
const LEAVES = Object.fromEntries(
  keys(WRITE).flatMap((how) =>
    keys(WHEN).flatMap((when) =>
      keys(BEFORE).flatMap((before) =>
        keys(END).flatMap((end) =>
          [true, false].map((seen) => [
            `${seen ? 'seen' : 'leaf'}-${how}-${when}-${before}-${end}`,
            `const fs = require('fs'); ${BEFORE[before]} ${WHEN[when](
              `${WRITE[how]} ${
                seen
                  ? "fs.writeFileSync(process.argv[2] + '.seen', fs.readFileSync(process.argv[2], 'utf8'));"
                  : ''
              } ${END[end]}`,
            )}`,
          ]),
        ),
      ),
    ),
  ),
);
const between = (stdio: string) =>
  `require('child_process').spawn('node', process.argv.slice(2), { stdio: ${stdio} }).on('close', (c) => { process.exitCode = c; });`;
const OWN = `const fs = require('fs'), fd = fs.openSync(process.argv[3], 'w'); require('child_process').spawn('node', process.argv.slice(2), { stdio: ['ignore', fd, 'ignore'] }).on('close', (c) => { fs.closeSync(fd); process.exitCode = c; });`;
const KIND_PROGRAMS = {
  ...LEAVES,
  inherit: between("'inherit'"),
  stdout: between("['ignore', process.stdout, 'ignore']"),
  fd1: between("['ignore', 1, 'ignore']"),
  own: OWN,
  later: `require('child_process').spawn('node', ['idle.js']).on('close', () => { ${OWN} });`,
  idle: '',
  cat: "let s = ''; process.stdin.on('data', (d) => { s += d; }); process.stdin.on('end', () => process.stdout.write(s));",
};
const KIND_PARENT = `
const cp = require('child_process'), fs = require('fs');
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return 'none'; } };
const text = (c) => { const got = { s: '' }; c.stdout.on('data', (d) => { got.s += d; }); return got; };
const pipe = (...above) => ({ run: (f, x, done) => { const c = cp.spawn('node', [...above, f, x]); const got = text(c); c.on('close', (code) => done([code, got.s])); } });
const file = (above, { seen = true, before = () => {}, both = false } = {}) => ({ seen, run: (f, x, done) => {
  const fd = fs.openSync(x, 'w+');
  before(x);
  cp.spawn('node', [...above, f, x], { stdio: ['ignore', fd, both ? fd : 'ignore'] }).on('close', (code) => {
    const bytes = Buffer.alloc(64), n = fs.readSync(fd, bytes, 0, 64, 0);
    fs.closeSync(fd);
    done([code, bytes.toString('utf8', 0, n), ...(seen ? [read(x + '.seen')] : [])]);
  });
} });
const byPath = (above) => ({ seen: true, run: (f, x, done) => { cp.spawn('node', [above, f, x]).on('close', (code) => done([code, read(x), read(x + '.seen')])); } });
const own = (...above) => ({ own: true, run: (f, x, done) => { cp.spawn('node', [...above, f, x], { stdio: ['ignore', 'inherit', 'ignore'] }).on('close', (code) => done([code])); } });
const unlink = { seen: false, before: (x) => fs.unlinkSync(x) };
const SOURCES = {
  pipe: pipe(),
  'inherit to a pipe': pipe('inherit.js'), 'process.stdout to a pipe': pipe('stdout.js'), 'fd 1 to a pipe': pipe('fd1.js'),
  'a pipe 2 above': pipe('inherit.js', 'inherit.js'), 'a pipe 3 above': pipe('inherit.js', 'fd1.js', 'stdout.js'),
  "the root's own output": own(), "the root's own output, 1 between": own('inherit.js'), "the root's own output, 2 between": own('inherit.js', 'fd1.js'),
  "another child's stdin": { run: (f, x, done) => {
    const to = cp.spawn('node', ['cat.js']), got = text(to); let code;
    to.on('close', () => done([code, got.s]));
    cp.spawn('node', [f, x], { stdio: ['ignore', to.stdin, 'ignore'] }).on('close', (c) => { code = c; to.stdin.end(); });
  } },
  'file fd': file([]), 'file fd for both': file([], { both: true }),
  'fs.WriteStream': { seen: true, run: (f, x, done) => { const w = fs.createWriteStream(x); w.on('open', () => cp.spawn('node', [f, x], { stdio: ['ignore', w, 'ignore'] }).on('close', (code) => { w.destroy(); done([code, read(x), read(x + '.seen')]); })); } },
  'inherit to a file': file(['inherit.js']), 'process.stdout to a file': file(['stdout.js']), 'fd 1 to a file': file(['fd1.js']),
  'a file 2 above': file(['inherit.js', 'inherit.js']), 'a file 3 above': file(['inherit.js', 'fd1.js', 'stdout.js']),
  'an unlinked file': file([], unlink), 'an unlinked file 2 above': file(['inherit.js', 'inherit.js'], unlink),
  'a renamed file 1 above': file(['inherit.js'], { seen: false, before: (x) => fs.renameSync(x, x + '.moved') }),
  "a nested parent's own file": byPath('own.js'), "a nested parent's file, opened after another child": byPath('later.js'),
  ignore: { run: (f, x, done) => { cp.spawn('node', [f, x], { stdio: 'ignore' }).on('close', (code) => done([code])); } },
};
// Ways further up differ from their neighbour by the chain alone: one write, both moments, both ends.
const BRIEF = /above|between|unlinked|renamed|nested|own output/;
const leaves = ${JSON.stringify(Object.keys(LEAVES))};
const cells = Object.keys(SOURCES).flatMap((source) =>
  leaves.filter((leaf) => leaf.startsWith(SOURCES[source].seen ? 'seen' : 'leaf') && (!BRIEF.test(source) || /writeSync-(body|tick)-(stderr|stdout)/.test(leaf))).map((leaf) => [source, leaf]));
let id = 0;
const ask = async ([source, leaf]) => {
  const x = 'x' + ++id;
  return new Promise((done) => SOURCES[source].run(leaf + '.js', x, done));
};
(async () => {
  // On the root's own output: one at a time, between marks.
  for (const cell of cells.filter(([source]) => SOURCES[source].own)) {
    process.stdout.write('[[' + cell.join(': ') + '|');
    const [code] = await ask(cell);
    process.stdout.write('|' + code + ']]\\n');
  }
  const rest = cells.filter(([source]) => !SOURCES[source].own);
  const lane = async () => { for (let cell; (cell = rest.shift()); ) console.log('ROW ' + JSON.stringify([cell.join(': '), JSON.stringify(await ask(cell))])); };
  await Promise.all([lane(), lane(), lane(), lane()]);
  console.log('END');
})();
`;

test("every kind of a same-realm child's output gets what Node's gets, and a file at once", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, KIND_PROGRAMS, KIND_PARENT);
  expect(Object.keys(SWEPT)).toEqual([...OUTPUT_KINDS]);
  const sources = (answers: Answers) =>
    [...new Set(Object.keys(answers).map((row) => row.slice(0, row.indexOf(': '))))].sort();
  expect(sources(node)).toEqual(Object.values(SWEPT).flat().sort());
  expect(rifty).toEqual(node);
});

// The parent of a grandchild that prints on the same output ends by itself, in one of its first turns. What its child
// printed before that arrives. Known divergence, not of the output: a same-realm child ends with its parent, where
// Node's goes on (`goesOn`: what it prints later). Red on rifty's side there: it goes on now → compare with Node.
const PRINTS = {
  tick: "console.log('a'); process.nextTick(() => console.log('b'));",
  tickexit: "console.log('a'); process.nextTick(() => { console.log('b'); process.exit(0); });",
  job: "console.log('a'); Promise.resolve().then(() => console.log('b'));",
  body: "console.log('a'); console.log('b');",
  immediate: "console.log('a'); setImmediate(() => console.log('b'));",
  timer: "console.log('a'); setTimeout(() => console.log('b'), 10);",
};
const LEAVE = '() => process.exit(0)';
const LEAVES_WHEN = {
  spawn: `c.on('spawn', ${LEAVE});`,
  'spawn tick': `c.on('spawn', () => process.nextTick(${LEAVE}));`,
  'tick tick': `process.nextTick(() => process.nextTick(${LEAVE}));`,
  job: `Promise.resolve().then(${LEAVE});`,
  'jobs tick': `(async () => { for (let i = 0; i < 5; i++) await null; process.nextTick(${LEAVE}); })();`,
  immediate: `setImmediate(${LEAVE});`,
  exit: `c.on('exit', ${LEAVE});`,
  throws: "c.on('exit', () => { throw new Error('x'); });",
};
const goesOn: Record<string, readonly string[]> = {
  spawn: ['tick', 'tickexit', 'immediate', 'timer'],
  'spawn tick': ['immediate', 'timer'],
  'tick tick': ['immediate', 'timer'],
  job: ['tick', 'tickexit', 'job', 'immediate', 'timer'],
  'jobs tick': ['immediate', 'timer'],
  immediate: ['immediate', 'timer'],
};
const ENDS_PROGRAMS = {
  ...Object.fromEntries(keys(PRINTS).map((name) => [`prints-${name}`, PRINTS[name]])),
  ...Object.fromEntries(
    keys(LEAVES_WHEN).map((name) => [
      `leaves-${name.replace(' ', '-')}`,
      `const c = require('child_process').spawn('node', [process.argv[2]], { stdio: 'inherit' }); ${LEAVES_WHEN[name]}`,
    ]),
  ),
};
const ENDS_PARENT = `
const cp = require('child_process');
(async () => {
  for (const when of ${JSON.stringify(keys(LEAVES_WHEN))}) for (const prints of ${JSON.stringify(keys(PRINTS))}) {
    const answer = await new Promise((done) => cp.execFile('node', ['leaves-' + when.replace(' ', '-') + '.js', 'prints-' + prints + '.js'], (e, out) => done([e ? e.code : 0, out])));
    console.log('ROW ' + JSON.stringify([when + ': ' + prints, JSON.stringify(answer)]));
  }
  console.log('END');
})();
`;

test('what a same-realm child printed on an output it inherited arrives, its parent gone or not', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, ENDS_PROGRAMS, ENDS_PARENT);
  expect(Object.keys(node)).toHaveLength(48);
  const expected = Object.entries(node).map(([row, answer]) => {
    const [when, prints] = row.split(': ') as [string, string];
    return [row, goesOn[when]?.includes(prints) ? '[0,"a\\n"]' : answer];
  });
  expect(rifty).toEqual(Object.fromEntries(expected));
});

// Who answers for a throw in a parent's 'data' listener: that parent, be it the root program, its child or that one's
// child; not the child that writes, nor the realm. A root without a handler ends, in Node too: not asked.
const CHILD_HANDLER =
  "process.on('uncaughtException', (e) => { console.error('CHILD got ' + e.message); process.exit(9); });";
const PARENT_HANDLER =
  "process.on('uncaughtException', (e) => console.log('PARENT got ' + e.message));";
const PRINTS_WHEN = {
  body: (run: string) => run,
  tick: (run: string) => `process.nextTick(() => { ${run} });`,
  timer: (run: string) => `setTimeout(() => { ${run} }, 15);`,
  immediate: (run: string) => `setImmediate(() => { ${run} });`,
  exit: (run: string) => `${run} process.exit(0);`,
};
const SAYS = { stdout: "console.log('a');", stderr: "console.error('a');" };
const HANDLERS = ['parent', 'child', 'both', 'none'] as const;
const ROLE_ROWS = keys(PRINTS_WHEN).flatMap((when) =>
  keys(SAYS).flatMap((stream) => HANDLERS.map((handler) => ({ when, stream, handler }))),
);
const ROLE_PROGRAMS = Object.fromEntries(
  ROLE_ROWS.flatMap(({ when, stream, handler }) => {
    const row = `${when}-${stream}-${handler}`;
    const child = handler === 'child' || handler === 'both' ? CHILD_HANDLER : '';
    const own = handler === 'parent' || handler === 'both' ? PARENT_HANDLER : '';
    return [
      [`child-${row}`, `${child} ${PRINTS_WHEN[when](SAYS[stream])}`],
      [
        `nested-${row}`,
        `${own} const c = require('child_process').spawn('node', ['child-${row}.js']); c.${stream}.once('data', () => { throw new Error('boom'); }); c.on('close', (code, signal) => console.log('child ' + code + ' ' + signal));`,
      ],
      [
        `third-${row}`,
        `const c = require('child_process').spawn('node', ['nested-${row}.js']); c.stdout.pipe(process.stdout, { end: false }); c.stderr.pipe(process.stderr, { end: false }); c.on('close', (code) => console.log('nested ' + code));`,
      ],
    ];
  }),
);
const ROLE_PARENT = `
const cp = require('child_process');
const lines = (s) => s.split('\\n').filter((l) => /got boom|^child |^nested |Error: boom/.test(l)).join('|');
const ended = (c, done) => { let out = '', err = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; }); c.on('close', (code, signal) => done([code, signal, lines(out), lines(err)])); };
const root = (row, stream, done) => {
  const got = [], on = (e) => got.push('ROOT got ' + e.message);
  process.on('uncaughtException', on);
  const c = cp.spawn('node', ['child-' + row + '.js']);
  let err = '';
  c.stderr.on('data', (d) => { err += d; });
  c[stream].once('data', () => { throw new Error('boom'); });
  c.on('close', (code, signal) => setTimeout(() => { process.off('uncaughtException', on); done([code, signal, got.join(), lines(err)]); }, 5));
};
(async () => {
  for (const { when, stream, handler } of ${JSON.stringify(ROLE_ROWS)}) {
    const row = when + '-' + stream + '-' + handler;
    const ask = async (role, run) => console.log('ROW ' + JSON.stringify([role + ' ' + row, JSON.stringify(await new Promise(run))]));
    if (handler === 'parent' || handler === 'both') await ask('root', (done) => root(row, stream, done));
    await ask('nested', (done) => ended(cp.spawn('node', ['nested-' + row + '.js']), done));
    await ask('third', (done) => ended(cp.spawn('node', ['third-' + row + '.js']), done));
  }
  console.log('END');
})();
`;

test("a throw in a reader of a same-realm child's output is its parent's, whatever the parent", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, ROLE_PROGRAMS, ROLE_PARENT);
  expect(Object.keys(node)).toHaveLength(100);
  expect(rifty).toEqual(node);
});
