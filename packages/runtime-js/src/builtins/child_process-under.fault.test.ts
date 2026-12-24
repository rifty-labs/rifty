import { expect, it } from 'vitest';
import './index.ts';
import { spawnUnder } from './child_process-under.ts';
import { spawn } from './child_process.ts';

/** A child that does not start, `code` its error's. */
function refused(code: string | undefined, signal: AbortSignal) {
  const stderr: string[] = [];
  const write = (chunk: Uint8Array | string) => void stderr.push(String(chunk));
  const stdio = { cwd: '/', env: {}, stdout: { write }, stderr: { write }, signal };
  const run = spawnUnder(1, 'node', ['a.js'], stdio, undefined, () => {
    const child = spawn('/no/such/program');
    child.prependOnceListener('error', (error: unknown) => Object.assign(error as Error, { code }));
    return child;
  });
  return { run, stderr };
}

it.each(['ENOENT', 'EAGAIN', undefined])(
  'a program whose child cannot start (%s) is told so, and goes on',
  async (code) => {
    const { run, stderr } = refused(code, new AbortController().signal);
    expect(await run).toEqual({ code: 127, signal: null });
    expect(stderr).toEqual([expect.stringMatching(/^node: .+\n$/u)]);
  },
);

it('one that a signal ended elsewhere waits for that word, and says nothing', async () => {
  const dying = new AbortController();
  const { run, stderr } = refused('ESRCH', dying.signal);
  const before = refused('ENOENT', new AbortController().signal);
  expect(await Promise.race([run.then(() => 'went on'), before.run.then(() => 'waits')])).toBe(
    'waits',
  );
  dying.abort();
  await run;
  expect(stderr).toEqual([]);
});

it('one that has heard already does not wait', async () => {
  const { run, stderr } = refused('ESRCH', AbortSignal.abort());
  await run;
  expect(stderr).toEqual([]);
});
