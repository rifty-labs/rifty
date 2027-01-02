import {
  DENIES_ERRORS,
  INSTALL,
  type Row,
  besideNpm,
  digest,
} from './fixtures/optional-script-gap.ts';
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
  ...line(DENIES_ERRORS),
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

// Declared (compat package-tooling.md): the same in the install script of an optional package, the only one
// with a script. The installer takes the gap for the script's failure: the install is not undone, and the
// line goes on. Red: rifty knows
// the gap, and the tree is as before the command.
test('no-COI: an install script that replaces Error[Symbol.hasInstance] before its gap does not undo the install', async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'Chromium transport');
  test.setTimeout(120_000);
  const row: Row = {
    name: 'denies',
    dependencies: { plain: '1.0.0' },
    optionalDependencies: { denies: '1.0.0' },
    line: `${INSTALL}; echo after > after`,
  };
  const { npm, rifty } = await besideNpm(page, [row]);
  const [theirs, ours] = [npm[row.name]!, rifty[row.name]!];
  expect.soft(theirs.files['node_modules/plain/package.json']).toBeDefined();
  expect.soft(theirs.files['node_modules/denies/package.json']).toBeUndefined();
  expect.soft(ours.end).toMatchObject({
    ...{ status: 'failed', exitCode: null },
    error: { name: 'NotImplementedError', feature: 'worker_threads.Worker' },
  });
  expect.soft(digest(ours.files)).toEqual(digest(theirs.files));
});
