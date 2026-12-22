import { expect, it } from 'vitest';
import { ProcessManager } from '../src/process-manager.ts';

// The same-realm abort reason is made at the first end (ADR-0620), after guest code may have replaced
// `Error` or `Object.assign` or locked `Error.prototype.name` (SES `lockdown`). As when it was made at
// load: the end aborts the signal, `kill` does not throw. This file's first end is this test's.
it('the first end after a guest replaced the intrinsics still aborts with the same reason', async () => {
  const manager = new ProcessManager();
  const signals: AbortSignal[] = [];
  const spawn = () =>
    manager.spawn('probe', (io) => {
      signals.push(io.signal);
      return new Promise(() => {});
    });
  const first = spawn();
  const second = spawn();
  await Promise.resolve();
  const NativeError = Error;
  const assign = Object.assign;
  const name = Object.getOwnPropertyDescriptor(Error.prototype, 'name');
  const guest = new Error('guest intrinsic');
  globalThis.Error = new Proxy(NativeError, {
    construct() {
      throw guest;
    },
  });
  Object.assign = () => {
    throw guest;
  };
  Object.defineProperty(NativeError.prototype, 'name', { ...name, writable: false });
  try {
    first.kill();
    second.kill();
  } finally {
    globalThis.Error = NativeError;
    Object.assign = assign;
    Object.defineProperty(NativeError.prototype, 'name', name as PropertyDescriptor);
  }
  const [reason, other] = signals.map((signal) => (signal.aborted ? signal.reason : undefined));
  expect(reason).toBeInstanceOf(NativeError);
  expect(other).toBe(reason);
  expect(Object.keys(reason)).toEqual(['name']);
  expect(Reflect.ownKeys(reason)).toEqual(['stack', 'message', 'name']);
  expect(Object.getOwnPropertyDescriptor(reason, 'name')).toEqual({
    value: 'AbortError',
    writable: true,
    enumerable: true,
    configurable: true,
  });
  expect([reason.name, reason.message, reason.stack]).toEqual([
    'AbortError',
    'This operation was aborted',
    'AbortError: This operation was aborted',
  ]);
});
