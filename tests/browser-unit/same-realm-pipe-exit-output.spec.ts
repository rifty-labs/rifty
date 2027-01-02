import { expect, test } from '@playwright/test';
import { bothSides } from './fixtures/same-realm-parent.ts';

// A `node` child in its parent's realm (SDK without a toolchain), read by its parent through 'pipe' (B44): what it
// wrote before it ended reaches the parent whole and in its order, ahead of the streams' ends and 'close'. On `main`
// an end before the child's first macrotask gave the right status and no output. Each answer is Node's, asked beside.
// Not here: an unhandled rejection or a throw in a promise job (B45); a throw in the root's 'end' listener, which ends
// the sandbox Worker, on `main` too (backlog `child-lifecycle-gaps`). Other sinks: `same-realm-non-pipe-output.spec.ts`.
const MOMENT: Record<string, (body: string) => string> = {
  body: (b) => b,
  tick: (b) => `process.nextTick(() => { ${b} });`,
  await: (b) => `(async () => { await null; ${b} })();`,
  job: (b) => `Promise.resolve().then(() => { ${b} });`,
  writecb: (b) => `process.stdout.write('o3\\n', () => { ${b} });`,
  timer: (b) => `setTimeout(() => { ${b} }, 5);`,
};
const WAY: Record<string, string> = {
  self: '',
  exit3: 'process.exit(3);',
  throw: "throw new Error('boom');",
  kill: "process.kill(process.pid, 'SIGKILL');",
};
const PROGRAMS: Record<string, string> = {
  'tick-order': "console.log('o1'); process.nextTick(() => console.log('tick'));",
  'tick-order-exit':
    "console.log('o1'); process.nextTick(() => { console.log('tick'); process.exit(0); });",
  // Node's documented default `maxBuffer`, 1024 * 1024: one byte over, and exactly it.
  'over-max': "process.stdout.write('x'.repeat(1024 * 1024) + 'y', () => process.exit(0));",
  'at-max': "process.stdout.write('x'.repeat(1024 * 1024 - 1) + 'y', () => process.exit(0));",
  'long-out': "process.stdout.write('12345'); process.exit(0);",
  'long-err': "process.stderr.write('12345'); process.exit(0);",
  'mid-pipe':
    "console.log('m1'); const c = require('child_process').spawn('node', ['k-tick-exit3.js']); c.stdout.pipe(process.stdout, { end: false }); c.on('close', (code) => { console.log('mid close ' + code); process.exit(0); });",
  'mid-collect':
    "const c = require('child_process').spawn('node', ['k-body-exit3.js']); let o = ''; c.stdout.on('data', (d) => { o += d; }); c.on('close', (code) => { console.log('got ' + o.trim().split('\\n').join(',') + ' ' + code); process.exit(0); });",
  'mid-exec':
    "require('child_process').execFile('node', ['k-job-exit3.js'], (e, o, r) => { console.log('got ' + (e && e.code) + ' ' + o.trim().split('\\n').join(',') + ' ' + r.trim().split('\\n').join(',')); process.exit(0); });",
};
for (const [m, at] of Object.entries(MOMENT))
  for (const [way, end] of Object.entries(WAY))
    PROGRAMS[`k-${m}-${way}`] =
      `console.log('o1'); console.error('e1'); ${at(`console.log('o2'); console.error('e2'); ${end}`)}`;
// A nested parent whose reader throws, with and without a handler of its own.
const ON = {
  data: "c.stdout.once('data', () => { throw new Error('mine'); });",
  end: "c.stdout.resume(); c.stdout.on('end', () => { throw new Error('mine'); });",
};
for (const m of ['body', 'tick', 'timer'])
  for (const [on, listen] of Object.entries(ON))
    for (const handled of [true, false])
      PROGRAMS[`mid-${on}-${m}-${handled ? 'handled' : 'bare'}`] =
        `${handled ? "process.on('uncaughtException', (e) => { console.log('got ' + e.message); });" : ''} const c = require('child_process').spawn('node', ['k-${m}-exit3.js']); ${listen} c.on('close', (code) => console.log('mid close ' + code));`;

// B45: a throw in a promise job is an unhandled rejection there.
const ENDS = Object.keys(MOMENT).flatMap((m) =>
  Object.keys(WAY)
    .filter((way) => !(way === 'throw' && (m === 'await' || m === 'job')))
    .flatMap((way) => ['spawn', 'fork', 'execFile'].map((how) => `ends ${how} ${m} ${way}`)),
);

const PARENT = `
const cp = require('child_process');
const lines = (s) => s.split('\\n').filter((l) => /^(o\\d|e\\d|m\\d|tick|Error: boom|Error: mine|got .*|mid .*)$/.test(l)).join('|');
// Letters of what the parent saw, in order: O/E the end of stdout/stderr, x 'exit', C 'close'. What is asked of them is
// what Node gives in every run: each stream ends and the child exits before 'close'. (A stream's own 'close' can
// follow the child's there.)
const order = (ev) => [ev.indexOf('O'), ev.indexOf('E'), ev.indexOf('x')].map((at) => at >= 0 && at < ev.indexOf('C')).join();
const watch = (c, done, extra = () => []) => {
  let o = '', e = '', ev = '', atExit = '';
  c.stdout.on('data', (d) => { o += d; }); c.stderr.on('data', (d) => { e += d; });
  c.stdout.on('end', () => { ev += 'O'; }); c.stderr.on('end', () => { ev += 'E'; });
  // What was read by 'exit': all of it, in Node (on main not always).
  c.on('exit', () => { ev += 'x'; atExit = lines(o) + '/' + lines(e); });
  c.on('close', (code, sig) => { ev += 'C'; done([code, sig, c.exitCode, c.signalCode, lines(o), lines(e), order(ev), atExit, ...extra()]); });
};
const start = {
  spawn: (f) => cp.spawn('node', [f]),
  fork: (f) => cp.fork('./' + f, [], { silent: true }),
};
const rows = {};
for (const row of ${JSON.stringify(ENDS)}) {
  const [, how, m, way] = row.split(' '), f = 'k-' + m + '-' + way + '.js';
  rows[row] = how === 'execFile'
    ? (done) => { let ev = ''; const c = cp.execFile('node', [f], (err, o, e) => { ev += 'K'; setTimeout(() => done([err ? err.code : 0, err ? err.signal : null, c.exitCode, c.signalCode, lines(o), lines(e), ev]), 0); }); c.on('exit', () => { ev += 'x'; }); }
    : (done) => watch(start[how](f), done);
}
// The child's writes in one stream keep their order against its tick (main: the tick's line came first).
for (const f of ['tick-order', 'tick-order-exit']) for (const how in start) rows['order ' + how + ' ' + f] = (done) => watch(start[how](f + '.js'), done);
// The root's reader throws; its handler takes it.
for (const m of ['body', 'tick', 'timer']) rows['throws root data ' + m] = (done) => {
  const log = [], take = (e) => log.push('got ' + e.message); process.on('uncaughtException', take);
  const c = cp.spawn('node', ['k-' + m + '-exit3.js']); let e = '';
  c.stderr.on('data', (d) => { e += d; });
  c.stdout.once('data', () => { throw new Error('mine'); });
  c.on('close', (code, sig) => setTimeout(() => { process.off('uncaughtException', take); done([code, sig, log.join(), lines(e)]); }, 5));
};
for (const name of ${JSON.stringify(Object.keys(PROGRAMS).filter((n) => /^mid-(data|end)/.test(n)))})
  rows['throws nested ' + name.slice(4)] = (done) => watch(cp.spawn('node', [name + '.js']), done);
rows['stdout destroyed'] = (done) => { const c = cp.spawn('node', ['k-body-exit3.js']); c.stdout.destroy(); let e = ''; c.stderr.on('data', (d) => { e += d; }); c.on('close', (code, sig) => done([code, sig, lines(e), c.stdout.destroyed])); };
rows['listener removed'] = (done) => { const c = cp.spawn('node', ['k-body-exit3.js']); let o = ''; const r = (d) => { o += d; }; c.stdout.on('data', r); c.stdout.off('data', r); c.on('close', (code) => done([code, o, c.stdout.readableEnded])); };
for (const f of ['over-max', 'at-max']) rows['maxBuffer ' + f] = (done) => cp.execFile('node', [f + '.js'], (err, o) => done([err ? err.code : 0, o.length]));
for (const f of ['long-out', 'long-err']) rows['maxBuffer 3 ' + f] = (done) => { const c = cp.execFile('node', [f + '.js'], { maxBuffer: 3 }, (err, o, e) => done([err && err.name, err && err.code, err && err.message, o, e, c.killed])); };
rows['two brothers'] = (done) => Promise.all(['k-body-exit3.js', 'k-tick-self.js'].map((f) => new Promise((ok) => watch(cp.spawn('node', [f]), ok)))).then(done);
for (const f of ['mid-pipe', 'mid-collect', 'mid-exec']) rows['nested ' + f] = (done) => watch(cp.spawn('node', [f + '.js']), done);
(async () => {
  for (const [row, run] of Object.entries(rows)) {
    const seen = {};
    for (let i = 0; i < 3; i++) { const a = JSON.stringify(await new Promise(run)); seen[a] = (seen[a] ?? 0) + 1; }
    console.log('ROW ' + JSON.stringify([row, JSON.stringify(seen)]));
  }
  console.log('END');
})();
`;

test("a same-realm child's output read through 'pipe' reaches its parent as Node's, however early it ends", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { node, rifty } = await bothSides(page, PROGRAMS, PARENT);
  expect(Object.keys(node)).toHaveLength(ENDS.length + 4 + 3 + 12 + 2 + 4 + 1 + 3);
  expect(rifty).toEqual(node);
});

// Known divergences, each with Node's answer beside rifty's: none is «right as it is».
// A row red on rifty's side: it became Node's → move it to PROGRAMS, drop it from compat `process.md`;
// it became a third answer → a regression. `main` gave none of these outputs (B44). Red on Node's side: the row's premise is gone, measure again.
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
  aborts: `console.log('pre'); console.error('perr'); process.abort();`,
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
