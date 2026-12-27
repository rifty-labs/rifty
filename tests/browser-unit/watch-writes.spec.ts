/**
 * A poll of `fs.watch` reads nothing until the project's store was written (ADR-0701), so every way
 * to write it has to be counted: of a way that is not, the program hears nothing.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { bootOwner, closeOwner, execLineKeys, gotoHarness } from './fixtures.ts';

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
      // To the terminal: an output file in the project would wake the poll for the write under test.
      const { exit, out } = await execLineKeys(page, `node watch.cjs ${WAYS}`, [
        { after: 'host: write', file: '/scratch/w-host', text: '1' },
        { after: 'host: remove', file: '/scratch/w-host', text: null },
      ]);
      expect(out.match(/(?<=^heard ).*?(?=\r?$)/gm)?.join(' '), out).toBe(WAYS);
      expect(exit.code).toBe(0);
    } finally {
      await closeOwner(page);
    }
  });
