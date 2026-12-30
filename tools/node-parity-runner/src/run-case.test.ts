import { expect, it } from 'vitest';
import { runCase } from './run-case.ts';
import type { ParityCase } from './types.ts';

const oracleFailure = `
  if (!require('node:process').versions.rifty) throw new Error('oracle-only');
`;

it('reports an oracle failure after the concurrent guest releases the console', async () => {
  const warn = console.warn;
  const result = await runCase('oracle', {
    code: `${oracleFailure}setTimeout(() => {}, 300);`,
  });
  expect(console.warn).toBe(warn);
  expect(result.error).toContain('oracle-only');
});

it('preserves both failures when an accessor-backed global also leaks', async () => {
  const original = globalThis.Buffer;
  try {
    await expect(
      runCase('both', {
        code: `${oracleFailure}
        globalThis.Buffer = class Replacement extends globalThis.Buffer {};
        throw new Error('rifty-only');
      `,
      }),
    ).rejects.toThrow(/both.*leaked.*oracle-only.*rifty-only/s);
  } finally {
    globalThis.Buffer = original;
  }
});

it("takes a case's listeners for fatal errors off the runner's process", async () => {
  const counts = () =>
    ['uncaughtException', 'unhandledRejection'].map((event) => process.listenerCount(event));
  const before = counts();
  const result = await runCase('listeners', {
    code: `
      process.on('uncaughtException', () => {});
      process.once('unhandledRejection', () => {});
      console.log(process.listenerCount('uncaughtException') > 0);
    `,
  });
  expect(result).toMatchObject({ match: true, nodeStdout: 'true' });
  expect(counts()).toEqual(before);
});

it('leaves the next case a default stack after vm/script-assigns-hook', async () => {
  const file = new URL('../cases/vm/script-assigns-hook.case.ts', import.meta.url).pathname;
  const { default: assignsHook } = (await import(file)) as { default: ParityCase };
  expect(await runCase(file, assignsHook)).toMatchObject({ match: true });
  expect(await runCase('next', { code: 'console.log(typeof new Error().stack)' })).toMatchObject({
    match: true,
    riftyStdout: 'string',
  });
});

it.each([
  ['the hook', `Error.prepareStackTrace = () => 'mine';`],
  ['no hook', 'Error.prepareStackTrace = undefined;'],
  ['the limit', 'Error.stackTraceLimit = 3;'],
])('names a case that leaves Error changed: %s', async (_, code) => {
  const { prepareStackTrace, stackTraceLimit } = Error;
  try {
    await expect(runCase('leaky', { code })).rejects.toThrow('leaky leaked a shared intrinsic');
  } finally {
    Object.assign(Error, { prepareStackTrace, stackTraceLimit });
  }
});

it('takes a case that gives the hook back', async () => {
  const code = `
    const { prepareStackTrace } = Error;
    Error.prepareStackTrace = () => 'mine';
    console.log(new Error().stack);
    Error.prepareStackTrace = prepareStackTrace;
  `;
  expect(await runCase('tidy', { code })).toMatchObject({ match: true, riftyStdout: 'mine' });
});
