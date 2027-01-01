import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// A module function's text holds `import(…)` as the source has it (parity `modules/function-source-text`).
// Code built from it by an indirect `eval` or `vm.runInThisContext` runs the browser's own `import()`:
// declared (`docs/backlog/runtime-js/eval-text-import.md`), a program that waits on nothing else ends
// with code 0 and no output. Node 24.16.0 on the same files (2027-01-01): `indirect dep`;
// `vm rejected ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING`.
const PROGRAMS = {
  'indirect.cjs': `const f = () => import('./dep.mjs');
(0, eval)('(' + f + ')')().then((m) => console.log('indirect', m.default), (e) => console.log('indirect rejected', e.name));
`,
  'vm.cjs': `const f = () => import('./dep.mjs');
require('node:vm').runInThisContext('(' + f + ')')().then((m) => console.log('vm', m.default), (e) => console.log('vm rejected', e.code || e.name));
`,
};
test('a function text run by an indirect eval or vm: the browser import() ends the program silently (declared)', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'function-text-elsewhere',
    persistence: 'ephemeral',
    hiddenEmptyBoot: true,
  });
  try {
    await writeOwnerFile(page, '/scratch/dep.mjs', "export default 'dep';\n");
    for (const [name, text] of Object.entries(PROGRAMS)) {
      await writeOwnerFile(page, `/scratch/${name}`, text);
      const run = await execLine(page, `node ${name}`);
      expect({ name, out: run.out, exit: run.exit }).toEqual({ name, out: '', exit: 0 });
    }
  } finally {
    await closeOwner(page);
  }
});
