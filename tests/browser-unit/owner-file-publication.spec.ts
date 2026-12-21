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

test('guest placement under app/node_modules sends only the changed app version per file', async ({
  page,
}) => {
  await page.addInitScript(installOwnerFrameTap);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-dir-versions',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  const count = 100;
  const edits = [
    "fs.writeFileSync(file, 'x')",
    'fs.truncateSync(file, 1)',
    'fs.chmodSync(file, 0o755)',
    'fs.utimesSync(file, 1, 2)',
    "fs.symlinkSync('0', dir + '/alias')",
    "fs.lutimesSync(dir + '/alias', 1, 2)",
  ];
  await writeOwnerFile(
    page,
    '/scratch/place.cjs',
    `
    const fs = require('node:fs');
    const dir = 'app/node_modules/pkg';
    const file = dir + '/0';
    if (process.argv[2] === 'setup') fs.mkdirSync(dir, {recursive: true});
    else if (process.argv[2] === 'edit') {
      ${edits.join(';\n')}
      // Force a private revision before the rename, even if its virtual parents already exist.
      fs.writeFileSync('/tmp/gap', 'private');
      fs.renameSync(file, dir + '/moved');
      fs.renameSync(dir + '/moved', file);
    } else for (let i = 0; i < ${count}; i++) fs.writeFileSync(dir + '/' + i, 'x');
  `,
  );
  const setup = await execLine(page, 'node place.cjs setup');
  expect(setup.exit, setup.out).toBe(0);
  const delta = ['dir-versions', ['/app']];
  for (const [command, expected] of [
    ['node place.cjs', Array.from({ length: count }, () => delta)],
    ['node place.cjs edit', [...edits.map(() => delta), 'snapshot', delta]],
  ] as const) {
    await page.evaluate(() => window.__ownerFrames?.mark());
    const run = await execLine(page, command);
    expect(run.exit, run.out).toBe(0);
    const seen = await page.evaluate(async (url) => {
      const fixture = await import(/* @vite-ignore */ url);
      const files = fixture.currentProject().files;
      const app = (entries: readonly { path: string; version: string }[], root = '') =>
        entries.find((entry) => entry.path === `${root}/app`)?.version;
      const frames = window.__ownerFrames?.stateDigests.map((digest) => JSON.parse(digest).frame);
      return {
        updates: frames?.map((frame) => {
          if (frame.type === 'snapshot') return frame.type;
          return [
            frame.type,
            frame.entries.map((entry: { path: string }) => entry.path.slice(frame.root.length)),
          ];
        }),
        versions: new Set(frames?.map((frame) => app(frame.entries, frame.root))).size,
        mirror: app(files.snapshot().entries),
        owner: app(await files.readdir('/')),
      };
    }, sealedWorkbenchFixtureUrl);
    expect(seen.updates).toEqual(expected);
    expect(seen.versions).toBe(expected.length);
    expect(seen.mirror).toBeTruthy();
    expect(seen.mirror).toBe(seen.owner);
  }
  await closeOwner(page);
});
