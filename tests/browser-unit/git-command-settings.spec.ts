import { expect, test } from '@playwright/test';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// simple-git 4.3.0 passes -c core.abbrev=40. A child of the hook starts git again.
const commit = `
const git = require('simple-git').simpleGit();
(async () => {
  const result = await git.commit('checked');
  const head = (await git.revparse(['HEAD'])).trim();
  console.log([result.commit.length, result.commit === head].join(' '));
})();
`;
const check = `
const {execFileSync} = require('node:child_process');
const {writeFileSync} = require('node:fs');
const length = execFileSync('git',['config','core.abbrev'],{encoding:'utf8'}).trim();
console.log(length,...process.argv.slice(2));
for(const path of process.argv.slice(2)) writeFileSync(path,'fixed\\n');
execFileSync('git',['add','--',...process.argv.slice(2)]);
`;

test('simple-git commit and a pre-commit hook filter staged names', async ({ page }) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'git-command-settings',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: new URL(registryUpstream({})).origin,
  });
  try {
    const files = {
      ...registryLockFile('package-lock.json', 'bu-simple-git-commit'),
      'package.json':
        '{"name":"bu-simple-git-commit","private":true,"dependencies":{"simple-git":"4.3.0"}}',
      'work/commit.cjs': commit,
      'work/check.cjs': check,
      'work/hook':
        '#!/bin/sh\ngit diff --cached --name-only --diff-filter=ACM | xargs node check.cjs > .git/seen\n',
    };
    for (const [path, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const run = async (line: string) => {
      const { exit, out } = await execLine(page, line);
      expect(exit, out).toBe(0);
      return out.replaceAll('\r\n', '\n');
    };
    await run('npm install --ignore-scripts');
    await run('cd work');
    await run(
      'git init -q -b main && git config user.name Example && git config user.email author@example.invalid',
    );
    await run(
      'echo base >a && echo old >old && echo remove >gone && git add a old gone && git commit -qm base',
    );
    await run(
      `mkdir -p .git/hooks && mv hook .git/hooks/pre-commit && node -e "require('node:fs').chmodSync('.git/hooks/pre-commit',0o755)"`,
    );
    await run(
      'echo edit >a && echo new >b && echo private >other && git add a b && git mv old renamed && git rm gone',
    );
    expect(await run('node commit.cjs')).toBe('40 true\n');
    expect(
      await run(
        'cat .git/seen && git show HEAD:a && git show HEAD:b && git show HEAD:renamed && cat other',
      ),
    ).toBe('40 a b\nfixed\nfixed\nold\nprivate\n');
    expect((await execLine(page, 'git config core.abbrev')).exit).toBe(1);
  } finally {
    await closeOwner(page);
  }
});
