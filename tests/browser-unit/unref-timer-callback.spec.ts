import { stripVTControlCharacters } from 'node:util';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';
import { runOwnerCommand } from './fixtures/message-port-ref-cases.ts';
import {
  type ProcessLifecycleCase,
  lifecycleRows,
  runLifecycleOracle,
} from './fixtures/process-lifecycle-cases.ts';

// #935: an unref'd timer armed in an I/O or host callback, 20 ms of work after it, runs as in Node
// (v24.16.0, 20 of 20 each), also when the entry is still pending (its loader hold on): Node's loop
// was running. Before the fix (#1498 at 19bdbb79e) rifty parked it.
const U = `setTimeout(() => console.log('L|U'), 1).unref();
const end = Date.now() + 20;
while (Date.now() < end);`;
const CALLS = {
  'random-bytes': "require('node:crypto').randomBytes(8, r)",
  'dns-lookup': "require('node:dns').lookup('localhost', r)",
  'subtle-digest': "crypto.subtle.digest('SHA-256', new Uint8Array(1)).then(r)",
};
const cases: ProcessLifecycleCase[] = Object.entries(CALLS).flatMap(([name, call]) => [
  {
    name: `${name}-callback`,
    files: { [`${name}-callback.cjs`]: `const r = () => {\n${U}\n};\n${call};\n` },
    nodeArgv: [`${name}-callback.cjs`],
  },
  {
    name: `${name}-awaited`,
    files: {
      [`${name}-awaited.mjs`]: `import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);\nawait new Promise((r) => ${call});\n${U}\n`,
    },
    nodeArgv: [`${name}-awaited.mjs`],
  },
]);

test("an unref'd timer armed in an I/O or host callback runs, as in Node (#935)", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-unref-timer-callback',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    // `node` needs the package-tree readiness stamp that an install publishes.
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    for (const testCase of cases) {
      const oracle = await runLifecycleOracle(testCase);
      expect(lifecycleRows(oracle.stdout), testCase.name).toEqual(['L|U']);
      for (const [path, content] of Object.entries(testCase.files))
        await writeOwnerFile(page, `/scratch/${path}`, content);
      for (let i = 0; i < 10; i++) {
        const run = await runOwnerCommand(page, `node ${testCase.nodeArgv[0]}`, 30_000);
        const out = stripVTControlCharacters(run.out);
        expect
          .soft({ rows: lifecycleRows(out), exit: run.exit }, `${testCase.name} run ${i}\n${out}`)
          .toEqual({ rows: ['L|U'], exit: 0 });
      }
    }
  } finally {
    await closeOwner(page);
  }
});
