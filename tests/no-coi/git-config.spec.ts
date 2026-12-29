import { readFileSync } from 'node:fs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine, writeOwnerFile } from '../browser-unit/fixtures.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const registryOrigin = new URL(registryUpstream({})).origin;
const oracle = `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`;
function projectFiles(scenario: string) {
  return {
    'package.json': readFileSync(
      new URL(`../registry-locks/${scenario}/package.json`, import.meta.url),
      'utf8',
    ),
    ...registryLockFile('package-lock.json', scenario),
  };
}

// vitesse-lite's postinstall. simple-git-hooks removes every unused hook in the directory it chose.
for (const custom of [true, false]) {
  test(`simple-git-hooks installs in ${custom ? '.custom' : '.git/hooks'} (COI)`, async ({
    page,
  }) => {
    await page.goto(oracle);
    await bootOwner(page, {
      workspaceId: 'git-config-hooks',
      template: 'hidden-empty',
      registryOrigin,
      persistence: 'ephemeral',
    });
    try {
      for (const [name, text] of Object.entries(projectFiles('bu-simple-git-hooks')))
        await writeOwnerFile(page, `/scratch/${name}`, text);
      const setup = `git init -q -b main${
        custom
          ? ' && git config core.hooksPath .custom && mkdir -p .git/hooks && echo keep >.git/hooks/pre-push'
          : ''
      }`;
      const init = await execLine(page, setup);
      expect(init.exit, init.out).toBe(0);
      const install = await execLine(page, 'npm install');
      expect(install.exit, install.out).toBe(0);
      expect(install.out).not.toMatch(/Not implemented|\[ERROR\]/);
      const dir = custom ? '.custom' : '.git/hooks';
      const check = await execLine(page, `test -x ${dir}/pre-commit && cat ${dir}/pre-commit`);
      expect(check.exit, check.out).toBe(0);
      expect(check.out.trimEnd()).toMatch(/pnpm lint-staged$/);
      if (custom) {
        const kept = await execLine(
          page,
          'test ! -e .git/hooks/pre-commit && cat .git/hooks/pre-push',
        );
        expect([kept.exit, kept.out.trim()]).toEqual([0, 'keep']);
      }
    } finally {
      await closeOwner(page);
    }
  });
}

const program = `
const git = require('simple-git').simpleGit();
(async () => {
  await git.addConfig('user.name','alpha');
  await git.addConfig('user.name','beta',true,'local');
  const got=await git.getConfig('user.name','local');
  const list=await git.listConfig('local');
  console.log(JSON.stringify([got.paths,got.value,got.values,list.files,list.all['user.name']]));
})();
`;
for (const coi of [true, false]) {
  test(`simple-git reads both local values and their origin (COI ${coi})`, async ({ page }) => {
    const files = { ...projectFiles('bu-simple-git-commit'), 'config.cjs': program };
    const line = 'npm install --ignore-scripts && git init -q -b main && node config.cjs';
    await page.goto(coi ? oracle : '/no-coi-harness.html');
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(coi);
    const run = async () => {
      if (coi) {
        await bootOwner(page, {
          workspaceId: 'git-config',
          template: 'hidden-empty',
          registryOrigin,
          persistence: 'ephemeral',
        });
        try {
          for (const [name, text] of Object.entries(files))
            await writeOwnerFile(page, `/scratch/${name}`, text);
          return await execLine(page, line);
        } finally {
          await closeOwner(page);
        }
      }
      return page.evaluate(
        async ({ root, files, line, registryOrigin }) => {
          const { createSandbox } = (await import(
            `/@fs${root}/packages/rifty/src/index.ts`
          )) as typeof import('../../packages/rifty/src/index.ts');
          const sandbox = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { persistence: 'ephemeral' },
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
              registryUrl: '/npm-registry',
              registryOrigin,
            },
          });
          try {
            const project = sandbox.project({ root: '/scratch' });
            for (const [name, text] of Object.entries(files))
              await project.fs.writeFile(name, text);
            const { exitCode, stdout, stderr } = await project.run(line).completion;
            return { exit: exitCode, out: stdout + stderr };
          } finally {
            sandbox.dispose();
          }
        },
        { root: process.cwd(), files, line, registryOrigin },
      );
    };
    const result = await run();
    expect(result.exit, result.out).toBe(0);
    const path = ['.git/config'];
    const values = ['alpha', 'beta'];
    expect(result.out).toContain(JSON.stringify([path, 'beta', values, path, values]));
  });
}
