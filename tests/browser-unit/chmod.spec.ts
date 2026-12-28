import { type Page, expect, test } from '@playwright/test';
import { CHMOD_PROGRAM } from '../fixtures/chmod-program.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

async function run(page: Page, command: string) {
  const { exit, out } = await execLine(page, command);
  expect(exit, `${command}\n${out}`).toBe(0);
  return out.replaceAll('\r\n', '\n');
}

test('npm builds an executable CLI and a new tab keeps the mode', async ({ page }) => {
  test.setTimeout(240_000);
  const boot = {
    workspaceId: 'chmod-build',
    template: 'hidden-empty',
    persistence: 'required',
  } as const;
  await gotoHarness(page);
  await bootOwner(page, boot);
  try {
    const files = {
      ...registryLockFile('package-lock.json', 'bu-typescript-6'),
      'package.json': JSON.stringify({
        name: 'ts6-bin',
        version: '1.0.0',
        private: true,
        devDependencies: { typescript: '6.0.3' },
        scripts: { build: 'tsc && chmod +x dist/cli.js' },
      }),
      'tsconfig.json': JSON.stringify({
        compilerOptions: { outDir: 'dist', rootDir: '.', skipLibCheck: true },
        files: ['cli.ts'],
      }),
      'cli.ts': '#!/usr/bin/env node\nconst message: string = "built";\nconsole.log(message);\n',
    };
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    await run(page, 'npm install && npm run build');
    const reinstall = async () => (await run(page, 'npm install')).replace(/ in \d+ms/, '');
    const installed = await reinstall();
    await run(page, 'chmod -R g+w . && test -x dist/cli.js');
    expect(await run(page, 'ls -l package.json')).toMatch(/^-rw-rw-r-- /);
    expect(await reinstall()).toBe(installed);
    const launch = 'test -x dist/cli.js && ./dist/cli.js';
    expect(await run(page, launch)).toBe('built\n');
    await closeOwner(page);
    await gotoHarness(page);
    await bootOwner(page, boot);
    expect(await run(page, launch)).toBe('built\n');
  } finally {
    await closeOwner(page);
  }
});

test('a chmod-enabled pre-commit hook and a child process change project files', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'chmod-hook',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    await run(page, 'git init && git config core.hooksPath .husky && mkdir .husky');
    await writeOwnerFile(
      page,
      '/scratch/.husky/pre-commit',
      '#!/bin/sh\necho verified >proof && git add proof\n',
    );
    await run(
      page,
      'chmod +x .husky/pre-commit && git add .husky/pre-commit && git commit -qm release',
    );
    expect(await run(page, 'git show HEAD:proof')).toBe('verified\n');
    await writeOwnerFile(page, '/scratch/activate.cjs', CHMOD_PROGRAM);
    expect(
      await run(page, "node activate.cjs && test -x 'built tool.sh' && './built tool.sh'"),
    ).toBe('755\nready\n');
  } finally {
    await closeOwner(page);
  }
});
