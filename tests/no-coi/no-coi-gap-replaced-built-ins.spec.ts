import { type Row, besideNpm } from './fixtures/optional-script-gap.ts';
import { expect, test } from './fixtures/test.ts';

const line = (replace: string) => ({
  files: {
    'a.js': `${replace}\nnew (require('node:worker_threads').Worker)('./w.js', { execArgv: ['--invalid-option'] });\n`,
  },
  line: 'node a.js || echo after > after',
});
const nothing: Row = { name: 'nothing', ...line('') };
const instance: Row = {
  name: 'Error[Symbol.hasInstance]',
  ...line(
    'Object.defineProperty(Error, Symbol.hasInstance, { configurable: true, value(error) { return this === Error && Error.isError(error); } });',
  ),
};
const own: Row = { name: 'Error', ...line('globalThis.Error = class extends Error {};') };

// Declared (compat process.md, shared realm). Red in the last two: rifty no longer asks what a program may
// replace. Then expect there what `nothing` has, and drop the compat words and
// docs/backlog/shell/line-end-known-by-replaceable-built-ins.md.
test('no-COI: a program that replaces Error hides the end of its line, or the gap’s feature', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(120_000);
  const { rifty } = await besideNpm(page, [nothing, instance, own]);
  const gap = { name: 'NotImplementedError', feature: 'worker_threads.Worker' };
  const failed = { status: 'failed', exitCode: null };
  expect.soft(rifty[nothing.name]!.end).toMatchObject({ ...failed, error: gap });
  expect.soft(rifty[nothing.name]!.files.after).toBeUndefined();
  expect.soft(rifty[instance.name]!.end).toMatchObject({ ...failed, error: gap });
  expect.soft(rifty[instance.name]!.files.after).toBe('after\n');
  expect.soft(rifty[own.name]!.end).toMatchObject({ ...failed, error: { name: 'Error' } });
  expect.soft(rifty[own.name]!.end.error!.feature).toBeUndefined();
  expect.soft(rifty[own.name]!.files.after).toBeUndefined();
});
