import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import {
  bootOwner,
  closeOwner,
  execLine,
  flushOwnerDurable,
  gotoHarness,
  sealedWorkbenchFixtureUrl,
  writeOwnerFile,
} from './fixtures.ts';
import { installOwnerFrameTap } from './owner-reaction-scope-tap.ts';

// One write in flight, so a burst cannot collapse into one owner write.
const PROGRAM = `const fs = require('node:fs');
const stream = fs.createWriteStream('out.bin');
let i = 0;
function next(error) {
  if (error) throw error;
  if (i === 256) return stream.end();
  stream.write(Buffer.alloc(65536, i++), next);
}
stream.on('finish', () => console.log('finished ' + i + ' ' + fs.statSync('out.bin').size));
next();`;

function nodeResult() {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-stream-'));
  try {
    const stdout = execFileSync(process.execPath, ['-e', PROGRAM], { cwd, encoding: 'utf8' });
    const bytes = readFileSync(join(cwd, 'out.bin'));
    return { stdout: stdout.trim(), sha: createHash('sha256').update(bytes).digest('hex') };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('guest WriteStream publishes each size without resending siblings and reopens with Node bytes', async ({
  page,
}) => {
  const expected = nodeResult();
  const boot = {
    workspaceId: 'bu-file-publication',
    template: 'hidden-empty' as const,
    persistence: 'required' as const,
  };
  await page.addInitScript(installOwnerFrameTap);
  await gotoHarness(page);
  await bootOwner(page, boot);
  await writeOwnerFile(page, '/scratch/write.cjs', PROGRAM);
  await writeOwnerFile(page, '/scratch/.gitignore', 'out.bin\n');
  await flushOwnerDurable(page);
  await page.evaluate(() => window.__ownerFrames?.mark());
  const run = await execLine(page, 'node write.cjs');
  expect(run.exit, run.out).toBe(0);
  expect(run.out).toContain(expected.stdout);
  await flushOwnerDurable(page);
  const seen = await page.evaluate(() =>
    window.__ownerFrames?.stateDigests.map((digest) => {
      const { frame } = JSON.parse(digest);
      return frame.entries.map((entry: { path: string; size: number }) => [
        entry.path.split('/').at(-1),
        entry.size,
      ]);
    }),
  );
  expect(seen).toEqual(Array.from({ length: 257 }, (_, index) => [['out.bin', index * 65536]]));
  await closeOwner(page);
  await page.reload();
  await bootOwner(page, boot);
  const reopened = await page.evaluate(async (fixtureUrl) => {
    const fixture = await import(/* @vite-ignore */ fixtureUrl);
    const files = fixture.currentProject().files;
    const { bytes, version } = await files.readFile('/out.bin');
    const entry = files.snapshot().entries.find((e: { path: string }) => e.path === '/out.bin');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return {
      sha: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join(''),
      versionMatches: entry?.version === version,
    };
  }, sealedWorkbenchFixtureUrl);
  expect(reopened).toEqual({ sha: expected.sha, versionMatches: true });
  await closeOwner(page);
});
