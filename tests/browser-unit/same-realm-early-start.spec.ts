import { expect, test } from '@playwright/test';
import { type Answers, bothSides } from './fixtures/same-realm-parent.ts';

// One property, backlog `same-realm-child-body-starts-at-spawn` (B50), known and not right: the body of a
// same-realm child runs right after `spawn`, ahead of its parent's ticks and promise jobs. A child ended before
// Node would have started the program has run, and what it printed to a 'pipe' arrives (B44 fixed its loss). On
// `main` it ran in the same cells; its output was lost in 67 of them, which looked like Node's answer.
// Two statements hold it to that: where the body does not run ahead on `main` (`NO_BODY`) the answer is Node's;
// status, signal and `AbortError` are Node's in every row.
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
  // Node's: asked only where no time passes before the end. Later ones race the start of the program there (1 in 20 on
  // a busy machine for `timeout0`, 1 in 400 for `timeout 1`).
  const atOnce = ENDS.filter((row) => !/immediate|timeout|5ms/u.test(row));
  expect(atOnce).toHaveLength(78);
  expect(part(node, 'child')).toMatchObject(
    Object.fromEntries(atOnce.map((row) => [row, ',,no body'])),
  );
  // Where the body has not run, all of it is Node's; elsewhere the body's output is there, whole.
  expect(part(rifty, 'child')).toEqual(Object.fromEntries(ENDS.map((row) => [row, childOf(row)])));
});
