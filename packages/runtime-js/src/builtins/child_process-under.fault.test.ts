import { expect, it } from 'vitest';
import './index.ts';
import { spawnUnder } from './child_process-under.ts';

/** The kernel refuses the child, as `ProcessManager.reserveRemoteProcess` does: by throwing. */
function refused(code: string | undefined, signal: AbortSignal) {
  const write = (): never => expect.unreachable('it wrote');
  const stdio = { cwd: '/', env: {}, stdout: { write }, stderr: { write }, signal };
  return async () =>
    spawnUnder(1, 'node', ['a.js'], stdio, undefined, false, () => {
      throw Object.assign(new Error('refused'), code && { code });
    });
}

it.each(['EAGAIN', undefined])('a refusal (%s) is told to the program at once', async (code) => {
  await expect(refused(code, new AbortController().signal)()).rejects.toThrow('refused');
});

it('a program that a signal ended waits for that word, and goes no further', async () => {
  const dying = new AbortController();
  let ended = false;
  const run = refused('ESRCH', dying.signal)().then(() => {
    ended = true;
  });
  await expect(refused(undefined, dying.signal)()).rejects.toThrow();
  expect(ended).toBe(false);
  dying.abort();
  await run;
});

it('one that has heard already does not wait', async () => {
  await refused('ESRCH', AbortSignal.abort())();
});
