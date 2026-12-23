import { expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { GIT_PROGRAM, GIT_PROGRAM_OUTPUT } from '../fixtures/git-program.ts';
import {
  SCRIPT_RUNNER_FILES,
  nodeScriptRunnerOutput,
} from '../fixtures/script-runner-acceptance.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// COI Workbench terminal: a guest runs `sh -c '<script>'` with `.bin` on PATH (ADR-0595).
test('a script runner guest runs sh -c with PATH bins as Node does', async ({ page }) => {
  test.setTimeout(120_000);
  const expected = nodeScriptRunnerOutput({ terminal: true });
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'child-process-commands',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [path, body] of Object.entries(SCRIPT_RUNNER_FILES)) {
      await writeOwnerFile(page, `/scratch/${path}`, body);
    }
    const result = await execLine(page, 'node runner.cjs');
    expect(result.exit, result.out).toBe(0);
    expect(result.out.replaceAll('\r\n', '\n')).toBe(expected);
  } finally {
    await closeOwner(page);
  }
});

// Readings: Node 24.16.0, git 2.53.0, simple-git 3.36.0 on Linux, 2026-12-23.
test('programs run git: a script, simple-git, an npm script', async ({ page }) => {
  test.setTimeout(180_000);
  await gotoHarness(page);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await bootOwner(page, {
    workspaceId: 'child-process-git',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  const files = {
    ...registryLockFile('package-lock.json', 'bu-simple-git'),
    'package.json':
      '{"name":"bu-simple-git","private":true,"scripts":{"changed":"git status --porcelain"},"dependencies":{"simple-git":"3.36.0"}}',
    '.npmrc': 'update-notifier=false\naudit=false\nprogress=false\n',
    '.gitignore': 'node_modules\npackage-lock.json\n',
    'simple.cjs': `
const git = require('simple-git')();
(async () => {
  await git.init();
  await git.add('.');
  console.log(JSON.stringify(await git.diff(['--cached', '--name-only'])));
  await git.raw('config', 'user.name', 'T');
  console.log(JSON.stringify(await git.raw('config', 'user.name')));
})();
`,
  };
  const run = async (line: string) => {
    const { exit, out } = await execLine(page, line);
    expect(exit, `${line}\n${out}`).toBe(0);
    return out.replaceAll('\r\n', '\n');
  };
  try {
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    await run('npm install --ignore-scripts');
    expect(await run('node simple.cjs')).toBe(
      `${JSON.stringify('.gitignore\n.npmrc\npackage.json\nsimple.cjs\n')}\n${JSON.stringify('T\n')}\n`,
    );
    // The template's own first commit holds package.json.
    expect(await run('npm run --silent changed')).toBe(
      'A  .gitignore\nA  .npmrc\nM  package.json\nA  simple.cjs\n',
    );
    await writeOwnerFile(page, '/scratch/program/note one.txt', 'note\n');
    await writeOwnerFile(page, '/scratch/program/program.cjs', GIT_PROGRAM);
    await run('cd program');
    expect(await run('node program.cjs')).toBe(GIT_PROGRAM_OUTPUT);
  } finally {
    await closeOwner(page);
  }
});
