/** Packages that declare a WebAssembly build and do not list it, in the Workbench as in native Node. */
import { expect, test } from '@playwright/test';
import { WASM_BINDING_LINES, wasmBindingFiles } from '../fixtures/wasm-bindings.ts';
import { type Run, runsInNode, runsInWorkbench } from './native-project.ts';

test('knip and argon2 run on the build npm leaves out, and the lock is npm’s', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(240_000);
  const files = wasmBindingFiles();
  const lines = [...WASM_BINDING_LINES, 'node hash.js async'];
  // The Workbench lays out a starter's manifest itself.
  const anywhere = (runs: readonly Run[]) =>
    runs.map((run) => ({ ...run, out: run.out.replace(/ (package\.json):\d+:\d+/g, ' $1') }));
  const expected = await runsInNode(files, lines, baseURL);
  expect(expected[0]?.out).toContain('unusedExport');
  expect(expected[1]?.out).toContain('$argon2id$');
  const runs = await runsInWorkbench(page, 'wasm-bindings', files, lines);
  expect(anywhere(runs)).toEqual(anywhere(expected));
});
