import { type Page, expect, test } from '@playwright/test';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

// Fault classes: torn-state × crash-between-steps, storage (docs/process/rules/fault-classes.md).
// A program's `node:sqlite` commits answer at once (ADR-0682) and reach OPFS in spaced batches: the tab is
// cut while it commits, at a moment the disk shows, and the next tab opens a consistent database.

const TRANSACTIONS = 3000;
/** A transaction the cut follows: once its row's bytes are on OPFS, every transaction before it was committed. */
const SEEN = 60;
const text = (i: number) => `row-${String(i).padStart(5, '0')}-`;
const PROGRAMS = {
  'commits.mjs': `import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('cut.db');
db.exec('CREATE TABLE IF NOT EXISTS t(i INTEGER PRIMARY KEY, v TEXT)');
const insert = db.prepare('INSERT INTO t VALUES(?, ?)');
let i = 0;
const next = () => {
  db.exec('BEGIN');
  insert.run(i, 'row-' + String(i).padStart(5, '0') + '-' + 'x'.repeat(400));
  db.exec('COMMIT');
  if (++i < ${TRANSACTIONS}) setTimeout(next, 1);
};
next();
`,
  'check.mjs': `import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync('cut.db');
const integrity = db.prepare('PRAGMA integrity_check').get().integrity_check;
const rows = db.prepare('SELECT i, v FROM t ORDER BY i').all();
const gaps = rows.filter((r, n) => r.i !== n || r.v !== 'row-' + String(n).padStart(5, '0') + '-' + 'x'.repeat(400));
console.log(JSON.stringify({ integrity, count: rows.length, gaps: gaps.length }));
`,
};

const boot = {
  workspaceId: 'sqlite-cut',
  template: 'hidden-empty' as const,
  persistence: 'required' as const,
};

/** Whether some file of the origin's storage holds `text`: no question to the owner, so no flush. */
const onDisk = (page: Page, wanted: string) =>
  page.evaluate(async (wanted) => {
    const walk = async (dir: FileSystemDirectoryHandle): Promise<boolean> => {
      for await (const entry of dir.values()) {
        if (entry.kind === 'directory') {
          if (await walk(entry as FileSystemDirectoryHandle)) return true;
          continue;
        }
        const file = await (entry as FileSystemFileHandle).getFile().catch(() => null);
        if (file && (await file.text().catch(() => '')).includes(wanted)) return true;
      }
      return false;
    };
    return walk(await navigator.storage.getDirectory());
  }, wanted);

test('the tab cut while a program commits: the database opens whole, every transaction before the landed one there', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await gotoHarness(page);
  await bootOwner(page, boot);
  for (const [name, source] of Object.entries(PROGRAMS))
    await writeOwnerFile(page, `/scratch/${name}`, source);
  const running = execLine(page, 'node commits.mjs').catch(() => null);
  await expect
    .poll(() => onDisk(page, text(SEEN)), { intervals: [20], timeout: 120_000 })
    .toBe(true);
  // As a crash: nothing is closed or flushed.
  const context = page.context();
  await page.close({ runBeforeUnload: false });
  void running;
  const next = await context.newPage();
  await gotoHarness(next);
  await bootOwner(next, boot);
  const { exit, out } = await execLine(next, 'node check.mjs');
  expect(exit, out).toBe(0);
  const { integrity, count, gaps } = JSON.parse(out) as {
    integrity: string;
    count: number;
    gaps: number;
  };
  expect(integrity).toBe('ok');
  // A prefix: whole transactions in order. Row SEEN's bytes were in a landed batch, so the ones before it
  // had committed (a hot journal may still undo SEEN itself).
  expect(gaps).toBe(0);
  expect(count).toBeGreaterThanOrEqual(SEEN);
  // The cut came while the program committed: not every transaction is there.
  expect(count).toBeLessThan(TRANSACTIONS);
  await closeOwner(next);
});
