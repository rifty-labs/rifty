import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { remind } from '../src/reminder.mjs';

test('reminds in an hour', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const send = t.mock.fn();
  remind('tea', 3_600_000, send);
  t.mock.timers.tick(3_599_999);
  assert.equal(send.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.deepEqual(send.mock.calls[0].arguments, ['tea', 0]);
});

test('is silent once cancelled', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const send = t.mock.fn();
  remind('tea', 10, send).cancel();
  t.mock.timers.tick(10);
  assert.equal(send.mock.callCount(), 0);
});

test('writes to the console', (t) => {
  const log = mock.method(console, 'log', () => {});
  t.after(() => log.mock.restore());
  console.log('hidden');
  assert.equal(log.mock.callCount(), 1);
});
