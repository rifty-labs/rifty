import { expect, test } from '@playwright/test';
import { WRITE_COMMIT } from '../fixtures/scm-history.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import type * as Fixture from './fixtures/sealed-playground-workbench.ts';

test('invalid Git history degrades SCM until a valid read, without losing an applied commit', async ({
  page,
}) => {
  await gotoHarness(page);
  const boot = { workspaceId: 'bu-scm-history', persistence: 'required' as const };
  await bootOwner(page, boot);
  await writeOwnerFile(page, '/scratch/history.cjs', WRITE_COMMIT);
  const result = await page.evaluate(async (url) => {
    const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
    const { scm, health, awaitDurability } = fixture.currentSessionTools();
    const guest = async (args = '') => {
      const { out, exit } = await fixture.executeProjectLine(`node history.cjs ${args}`);
      const oid = /[a-f0-9]{40}/.exec(out)?.[0];
      if (exit || !oid) throw new Error(out);
      // Join publication, then the automatic refresh it queued.
      await awaitDurability();
      await awaitDurability();
      return oid;
    };
    const before = await guest('1700000000 before');
    const visible = (await scm.refresh()).history[0]?.oid;
    const bad = await guest('1700000000000000000 nanoseconds');
    const issues: (string | undefined)[] = [];
    const stop = health.subscribe(({ issues: active }) =>
      issues.push(active.find((issue) => issue.scope === 'scm')?.recovery),
    );
    const seen: (string | undefined)[] = [];
    scm.subscribe(() => {
      throw new Error('isolated observer');
    });
    scm.subscribe((value) => seen.push(value.history[0]?.oid));
    const explicit = await scm.refresh().then(
      (s) => s.history[0]?.oid,
      (error: Error) => error.message,
    );
    const retry = await health.recover('scm').catch((error: Error) => error.message);
    await scm.stage('/history.cjs');
    const committed = await scm.commit('applied despite invalid parent');
    const head = await guest();
    stop();
    const retained = scm.snapshot().history[0]?.oid;
    const publications = seen.slice();
    const corrected = await guest('1700000001 corrected');
    const healed = health.snapshot();
    const recovered = (await scm.refresh()).history[0]?.oid;
    return {
      before,
      visible,
      bad,
      issues,
      explicit,
      retry,
      committed,
      head,
      retained,
      publications,
      corrected,
      healed,
      recovered,
      last: seen.at(-1),
    };
  }, sealedWorkbenchFixtureUrl);
  await closeOwner(page);
  await bootOwner(page, boot);
  const restored = await page.evaluate(async (url) => {
    const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
    return fixture.currentSessionTools().scm.snapshot().history[0]?.oid;
  }, sealedWorkbenchFixtureUrl);
  const saved = await execLine(page, `git log --oneline -n 2 ${result.committed}`);
  await closeOwner(page);
  expect(saved.exit, saved.out).toBe(0);
  expect(saved.out).toContain('applied despite invalid parent');
  expect(saved.out).toContain('nanoseconds');
  expect(result.visible).toBe(result.before);
  expect(result.bad).not.toBe(result.before);
  expect(result.head).toBe(result.committed);
  expect(result.committed).not.toBe(result.bad);
  expect(result.retained).toBe(result.before);
  expect(result.corrected).not.toBe(result.before);
  expect([result.recovered, result.last, restored]).toEqual(Array(3).fill(result.corrected));
  expect(result.healed.disposition).toBe('healthy');
  expect(result.explicit).toContain('Invalid SCM identity timestamp');
  expect(result.retry).toBe(result.explicit);
  expect(new Set(result.issues)).toEqual(new Set(['scm']));
  expect(result.publications).toEqual([result.before]);
});

test('importing invalid history still replaces files and invalidates open documents', async ({
  page,
}) => {
  await gotoHarness(page);
  await bootOwner(page, { workspaceId: 'bu-scm-import', persistence: 'required' });
  await writeOwnerFile(page, '/scratch/history.cjs', WRITE_COMMIT);
  await writeOwnerFile(page, '/scratch/note.txt', 'archived');
  const result = await page.evaluate(async (url) => {
    const fixture = (await import(/* @vite-ignore */ url)) as typeof Fixture;
    const { archive, scm, health } = fixture.currentSessionTools();
    const { documents, files } = fixture.currentProject();
    const writeHead = async (args: string) => {
      const { out, exit } = await fixture.executeProjectLine(`node history.cjs ${args}`);
      if (exit || !/[a-f0-9]{40}/.test(out)) throw new Error(out);
    };
    await writeHead('1700000000000000000 nanoseconds');
    const saved = await archive.export();
    await writeHead('1700000000 before');
    await fixture.writeProjectText('/scratch/note.txt', 'local');
    const before = (await scm.refresh()).history[0]?.message;
    const doc = await documents.open('/note.txt');
    const local = new TextDecoder().decode(doc.snapshot().bytes);
    await archive.import(saved);
    const stale = doc.snapshot().staleReason;
    const recovery = health.snapshot().issues.find((issue) => issue.scope === 'scm')?.recovery;
    const retained = scm.snapshot().history[0]?.message;
    const imported = new TextDecoder().decode((await files.readFile('/note.txt')).bytes);
    await doc.close();
    const explicit = await scm.refresh().catch((error: Error) => error.message);
    await writeHead('1700000001 repaired');
    const repaired = (await scm.refresh()).history[0]?.message;
    return {
      before,
      local,
      stale,
      recovery,
      retained,
      imported,
      explicit,
      repaired,
      disposition: health.snapshot().disposition,
    };
  }, sealedWorkbenchFixtureUrl);
  await closeOwner(page);
  expect(result.local).toBe('local');
  expect(result.imported).toBe('archived');
  expect(result.stale).toBe('reset');
  expect(result.before).toContain('before');
  expect(result.retained).toBe(result.before);
  expect(result.recovery).toBe('scm');
  expect(result.explicit).toContain('Invalid SCM identity timestamp');
  expect(result.repaired).toContain('repaired');
  expect(result.disposition).toBe('healthy');
});
