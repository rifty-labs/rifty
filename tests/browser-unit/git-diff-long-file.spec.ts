import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/** A lockfile as npm writes it, ten lines a package. */
function lockfile(packages: readonly number[]): string {
  const entries = packages.map((n) => [
    `node_modules/package-${String(n).padStart(5, '0')}`,
    {
      version: `1.${n % 40}.0`,
      resolved: `https://registry.npmjs.org/package-${n}/-/package-${n}-1.${n % 40}.0.tgz`,
      integrity: `sha512-${(n * 7919).toString(36)}`,
      license: 'MIT',
      dependencies: { [`package-${n + 1}`]: '^1.0.0' },
      engines: { node: '>=18' },
    },
  ]);
  const tree = { name: 'app', lockfileVersion: 3, packages: Object.fromEntries(entries) };
  return `${JSON.stringify(tree, null, 2)}\n`;
}

/** The lines of the hunks; git names a place in the file after the numbers, rifty does not. */
const hunks = (diff: string): string[] =>
  diff
    .slice(diff.indexOf('\n@@') + 1)
    .replace(/^(@@ .*? @@).*/gm, '$1')
    .split('\n');

test('git diff of a lockfile of 40 000 lines after an install, as git prints it', async ({
  page,
}) => {
  test.setTimeout(120_000);
  // A table of lines × lines is past the heap of a tab (4 GB) here.
  const all = Array.from({ length: 3440 }, (_, n) => n);
  const before = lockfile(all.filter((n) => n % 700 !== 3));
  const after = lockfile(all.filter((n) => n !== 900));
  expect(before.split('\n').length).toBeGreaterThan(40_000);
  const dir = mkdtempSync(join(tmpdir(), 'rifty-git-diff-'));
  try {
    writeFileSync(join(dir, 'before'), before);
    writeFileSync(join(dir, 'after'), after);
    const host = spawnSync('git', ['diff', '--no-index', '--no-color', 'before', 'after'], {
      cwd: dir,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1' },
      maxBuffer: 2 ** 26,
    });
    await gotoHarness(page);
    await bootOwner(page, { workspaceId: 'git-diff-long-file', template: 'hidden-empty' });
    await writeOwnerFile(page, '/scratch/package-lock.json', before);
    const staged = await execLine(page, 'git init -q && git add package-lock.json');
    expect(staged.exit, staged.out).toBe(0);
    await writeOwnerFile(page, '/scratch/package-lock.json', after);
    const diff = await execLine(page, 'git diff');
    expect(diff.exit, diff.out.slice(0, 400)).toBe(0);
    expect(hunks(diff.out.replaceAll('\r', ''))).toEqual(hunks(host.stdout));
  } finally {
    rmSync(dir, { recursive: true });
    await closeOwner(page);
  }
});
