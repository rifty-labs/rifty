import { expect, test } from '@playwright/test';
import { nodeBuiltinNamesProgram } from '../fixtures/node-builtin-names.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// ADR-0623 over the builtins of a Workbench program. no-COI twin: tests/no-coi/builtin-names.spec.ts.
test("every builtin of a program links Node's names", async ({ page }) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-builtin-names',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    const install = await execLine(page, 'npm install');
    expect(install.exit, install.out).toBe(0);
    const write = (path: string, text: string) => writeOwnerFile(page, `/scratch/${path}`, text);
    await write('list.cjs', "console.log(JSON.stringify(require('module').builtinModules));");
    const listed = await execLine(page, 'node list.cjs');
    expect(listed.exit, listed.out).toBe(0);
    const modules = JSON.parse(/\[".*"\]/u.exec(listed.out)![0]) as string[];
    const files = nodeBuiltinNamesProgram(modules.map((id) => id.replace(/^node:/u, '')));
    for (const [name, text] of Object.entries(files)) await write(name, text);
    await write(
      'print.mjs',
      "import { differ } from './main.mjs';\nconsole.log('@@' + JSON.stringify({ differ }) + '@@');",
    );
    const run = await execLine(page, 'node print.mjs');
    expect(run.exit, run.out).toBe(0);
    const { differ } = JSON.parse(/@@(.*)@@/su.exec(run.out)![1] as string);
    expect(differ).toEqual([]);
  } finally {
    await closeOwner(page);
  }
});
