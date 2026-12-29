import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE_TEST } from './run-node-test.ts';

/**
 * `mock`, mocked timers and dates, `t.assert`, `assert.register`, `run()`. The programs print to
 * stderr: the report on stdout comes at another tick than Node's (backlog runtime-js/next-tick-order-as-node).
 */
export default {
  setup: {
    files: {
      'project/mock.js': `
const { test, mock } = require('node:test');
const assert = require('node:assert');
const o = { n: 1, add(a, b) { return a + b + this.n; }, get g() { return 5; } };
test('fn and method', (t) => {
  const f = t.mock.fn((x) => x * 2, (x) => x * 3, { times: 1 });
  console.error(f(1), f(1), f.mock.callCount(), JSON.stringify(f.mock.calls.map((c) => [c.arguments, c.result])));
  const m = t.mock.method(o, 'add', () => 'mocked');
  console.error(o.add(1, 2), m.mock.calls[0].this === o);
  m.mock.mockImplementationOnce(() => 'once'); console.error(o.add(), o.add());
  t.mock.getter(o, 'g', () => 6); console.error(o.g);
  t.mock.property?.(o, 'n', 7); console.error(o.n);
});
test('restored after the test', () => console.error(o.add(1, 2), o.g, o.n));
test('timers', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'setImmediate', 'Date'], now: 1000 });
  const log = [];
  setTimeout(() => log.push('t' + Date.now()), 50);
  const i = setInterval(() => log.push('i' + Date.now()), 20);
  setImmediate(() => log.push('imm'));
  t.mock.timers.tick(45); clearInterval(i); t.mock.timers.runAll();
  console.error(log.join(), new Date().toISOString());
  t.mock.timers.setTime(5000); console.error(Date.now());
});
test('promise timers', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { setTimeout: wait } = require('node:timers/promises');
  const p = wait(1e6, 'done'); t.mock.timers.tick(1e6); console.error(await p);
});
test('real again', () => console.error(Date.now() > 1e12));
test('bad', () => { try { mock.fn(1); } catch (e) { console.error(e.name, e.code, e.message); } try { mock.method({}, 'x'); } catch (e) { console.error(e.name, e.code, e.message); } });
`,
      'project/context.js': `
const test = require('node:test');
test.assert.register('odd', (n) => { if (n % 2 === 0) throw new Error(n + ' is even'); });
test('plan', async (t) => { t.plan(2); t.assert.odd(1); await t.test('sub', () => {}); });
test('assert is counted', (t) => { t.plan(1); t.assert.strictEqual(1, 1); });
test('names', (t) => { console.error(t.name, t.fullName, t.signal.aborted, require('path').basename(t.filePath)); return t.test('inner', (u) => console.error(u.fullName)); });
test('skip in body', (t) => t.skip('why'));
test('todo in body', (t) => { t.todo('soon'); throw new Error('no'); });
test('hooks', async (t) => {
  t.before(() => console.error('before')); t.beforeEach((c) => console.error('beforeEach', c.name)); t.afterEach(() => console.error('afterEach')); t.after(() => console.error('after'));
  await t.test('1', () => console.error('body 1')); await t.test('2', () => console.error('body 2'));
});
test('waitFor', async (t) => { let n = 0; console.error(await t.waitFor(() => { if (++n < 3) throw new Error('x'); return n; }, { interval: 1 })); });
test('callback', (t, done) => setTimeout(done, 1));
test('callback fails', (t, done) => setTimeout(() => done(new Error('cb')), 1));
test.todo('todo shorthand'); test.skip('skip shorthand', () => { throw 1; });
`,
      'project/run.mjs': `
import { run } from 'node:test';
import { tap } from 'node:test/reporters';
const events = [];
const stream = run({ files: ['./inner.js'], isolation: 'none', concurrency: 1 });
stream.on('test:pass', (d) => events.push('pass ' + d.name + ' ' + d.nesting + ' ' + d.testNumber));
stream.on('test:fail', (d) => events.push('fail ' + d.name + ' ' + d.details.error.failureType + ' ' + d.details.error.cause.message));
stream.on('test:summary', (d) => events.push('summary ' + d.success + JSON.stringify(d.counts)));
stream.on('end', () => console.log(events.join('\\n')));
stream.resume();
for (const bad of [{ files: 1 }, { isolation: 'x' }, { shard: { index: 3, total: 2 } }, { watch: true, isolation: 1 }])
  try { run(bad); } catch (e) { console.log(e.name, e.code, e.message); }
`,
      'project/inner.js': `const { test } = require('node:test'); test('ok', () => {}); test('no', () => { throw new Error('bad'); });`,
    },
  },
  cwd: '/project',
  code: `${RUN_NODE_TEST}
run([['mock.js']], [['context.js']], [['--test-reporter=tap', 'context.js']], [['run.mjs']]);`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
} satisfies ParityCase;
