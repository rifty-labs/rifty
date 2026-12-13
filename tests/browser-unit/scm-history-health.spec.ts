import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import type * as Fixture from './fixtures/sealed-playground-workbench.ts';

// A guest tool writes nanoseconds where Git expects seconds. Only the author
// time is out of range. Git can still walk and commit on top of this history.
const WRITE_COMMIT = String.raw`
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const deflate = require('node:util').promisify(require('node:zlib').deflate);
const [timestamp, subject] = process.argv.slice(2);
async function write(type, body) {
  const bytes = Buffer.from(type + ' ' + Buffer.byteLength(body) + '\0' + body);
  const oid = createHash('sha1').update(bytes).digest('hex');
  const dir = '.git/objects/' + oid.slice(0, 2);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(dir + '/' + oid.slice(2), await deflate(bytes));
  return oid;
}
(async () => {
  const ref = '.git/' + fs.readFileSync('.git/HEAD', 'utf8').trim().slice(5);
  if (timestamp) {
    const tree = await write('tree', '');
    const oid = await write('commit', 'tree ' + tree + '\nauthor Ada <a@example.test> ' +
      timestamp + ' +0000\ncommitter Ada <a@example.test> 1700000000 +0000\n\n' + subject + '\n');
    fs.writeFileSync(ref, oid + '\n');
  }
  console.log(fs.readFileSync(ref, 'utf8').trim());
})();
`;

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
