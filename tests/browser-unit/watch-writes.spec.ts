/**
 * A poll of `fs.watch` reads nothing until the project's store was written (ADR-0701), so every way
 * to write it has to be counted: a way that is not leaves the program waiting here for ever.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  readOwnerFile,
  removeOwnerPath,
  writeOwnerFile,
} from './fixtures.ts';

const file = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const WAYS =
  'self handle append truncate utimes wasi rename promise stream child thread sh mkdir cp mv rm chmod link git npm host hostRemove';

for (const persistence of ['ephemeral', 'required'] as const)
  test(`every write of a project reaches a watcher: ${persistence} storage`, async ({ page }) => {
    await gotoHarness(page);
    await bootOwner(page, {
      workspaceId: `bu-watch-writes-${persistence}`,
      persistence,
      plan: {
        kind: 'node-cli',
        id: 'scratch',
        starterId: 'watch-writes',
        templateId: 'browser-unit:watch-writes',
        files: {
          '/package.json': file('../registry-locks/bu-callsites/package.json'),
          ...registryLockFile('/package-lock.json', 'bu-callsites'),
          '/watch.cjs': file('./fixtures/watch-writes/watch.cjs'),
        },
        firstMaterialization: { kind: 'install' },
        entryPath: '/watch.cjs',
      },
    });
    try {
      const run = execLine(page, `node watch.cjs ${WAYS} > out.txt`);
      run.catch(() => {}); // Stuck at a way: the polls below name it.
      const out = async () => (await readOwnerFile(page, '/scratch/out.txt')).text;
      await expect.poll(out, { timeout: 30_000 }).toContain('host: write');
      await writeOwnerFile(page, '/scratch/w-host', '1');
      await expect.poll(out).toContain('host: remove');
      await removeOwnerPath(page, '/scratch/w-host');
      expect((await run).exit).toBe(0);
      expect(
        (await out()).split('\n').filter((line) => line && !line.startsWith('host: ')),
      ).toEqual(WAYS.split(' '));
    } finally {
      await closeOwner(page);
    }
  });
