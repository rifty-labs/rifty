import { type Page, expect, test } from '@playwright/test';
import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import {
  NPM_OUTPUT,
  RELEASE_OUTPUT,
  SYNC_FILES,
  nodeSyncOutput,
} from '../fixtures/sync-programs.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import {
  bootOwner,
  closeOwner,
  execLine,
  execLineKeys,
  gotoHarness,
  writeOwnerFile,
} from './fixtures.ts';

// `spawnSync`, `execFileSync`, `execSync` in the Workbench terminal (ADR-0595 §6). Every option and
// failure against Node: parity `child_process/sync-forms`.

async function boot(page: Page, options: Record<string, unknown> = {}): Promise<void> {
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'child-sync',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    ...options,
  });
  for (const [path, text] of Object.entries(SYNC_FILES))
    await writeOwnerFile(page, `/scratch/${path}`, text);
}

const lines = (text: string): string => text.replaceAll('\r\n', '\n');

test('a program and its child run commands synchronously as Node does', async ({ page }) => {
  test.setTimeout(120_000);
  const expected = nodeSyncOutput('options.cjs');
  await boot(page);
  try {
    // The Workbench answers the first, the first program's own process answers the second.
    for (const line of ['node options.cjs', 'node nested.cjs options.cjs']) {
      const { exit, out } = await execLine(page, line);
      expect(exit, `${line}\n${out}`).toBe(0);
      expect(lines(out), line).toBe(expected);
    }
  } finally {
    await closeOwner(page);
  }
});

test('a worker_threads thread runs commands synchronously as Node does', async ({ page }) => {
  await boot(page);
  try {
    const idle = page.workers().length;
    for (const entry of ['thread.cjs', 'late-require.cjs']) {
      const { exit, out } = await execLine(page, `node ${entry}`);
      expect(exit, `${entry}\n${out}`).toBe(0);
      expect(lines(out), entry).toBe(nodeSyncOutput(entry));
      await expect.poll(() => page.workers().length, { timeout: 10_000 }).toBe(idle);
    }
    // A finished child's Worker is gone while the program that waited for it runs on.
    for (const entry of ['locked.cjs', 'locked.cjs thread']) {
      const { exit, out } = await execLine(page, `node ${entry}`);
      expect([exit, lines(out)], entry).toEqual([0, 'locked\n 0 false\n']);
    }
  } finally {
    await closeOwner(page);
  }
});

test('git, npm, husky and shelljs work from synchronous calls', async ({ page }) => {
  test.setTimeout(180_000);
  await page
    .context()
    .route('**/assets/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
  await boot(page, {
    registryOrigin: new URL(registryUpstream({})).origin,
    npmImageUrl: '/assets/npm.bin',
  });
  try {
    const files = {
      ...registryLockFile('package-lock.json', 'bu-child-sync'),
      'package.json':
        '{"name":"bu-child-sync","private":true,"scripts":{"three":"exit 3"},"dependencies":{"husky":"9.1.7","shelljs":"0.10.0"}}',
      '.npmrc': 'update-notifier=false\naudit=false\nprogress=false\n',
    };
    for (const [path, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${path}`, text);
    const installed = await execLine(page, 'npm install --ignore-scripts');
    expect(installed.exit, installed.out).toBe(0);
    for (const [line, expected] of [
      ['node release.cjs', RELEASE_OUTPUT],
      ['node npm.cjs', NPM_OUTPUT],
    ] as const) {
      const { exit, out } = await execLine(page, line);
      expect(exit, out).toBe(0);
      expect(lines(out)).toBe(expected);
    }
    // release.cjs installed the real husky hooks. Run git itself in the terminal.
    const hook = (name: string, body: string) =>
      writeOwnerFile(page, `/scratch/work/.husky/${name}`, body);
    await hook('pre-commit', 'echo rejected; exit 3\n');
    const refused = await execLine(page, 'git -C work commit --allow-empty -qm refused');
    expect([refused.exit, lines(refused.out)]).toEqual([
      1,
      'rejected\nhusky - pre-commit script failed (code 3)\n',
    ]);
    await hook('pre-commit', 'echo fixed >a.txt; git add a.txt\n');
    await hook('commit-msg', 'echo checked >>"$1"\n');
    const made = await execLine(
      page,
      'echo edit >work/a.txt && git -C work add a.txt && git -C work commit -qm release',
    );
    expect(made.exit, made.out).toBe(0);
    const result = await execLine(
      page,
      'git -C work show HEAD:a.txt && git -C work log -3 --format=%s',
    );
    expect(lines(result.out)).toBe('fixed\nrelease checked\nfirst one\n');
    await hook('pre-commit', 'git diff --cached --name-only; exit 3\n');
    const rejected = await execLine(
      page,
      'echo edit >work/a.txt && git -C work commit -qam rejected',
    );
    expect([rejected.exit, lines(rejected.out)]).toEqual([
      1,
      'a.txt\nhusky - pre-commit script failed (code 3)\n',
    ]);
    expect(lines((await execLine(page, 'git -C work show :a.txt && cat work/a.txt')).out)).toBe(
      'fixed\nedit\n',
    );
    await hook('pre-commit', 'git diff --cached --name-only && npm run --silent format\n');
    await hook('prepare-commit-msg', 'echo prepared >>"$1"\n');
    await hook('post-commit', 'git show :a.txt\n');
    await writeOwnerFile(page, '/scratch/work/.npmrc', 'update-notifier=false\n');
    await writeOwnerFile(
      page,
      '/scratch/work/package.json',
      JSON.stringify({ name: 'formatter', private: true, scripts: { format: 'node format.cjs' } }),
    );
    await writeOwnerFile(
      page,
      '/scratch/work/format.cjs',
      `require('node:fs').writeFileSync('a.txt','formatted\\n');
require('node:child_process').execFileSync('git',['add','a.txt']);`,
    );
    const all = await execLine(page, 'git -C work commit -qam all');
    expect([all.exit, lines(all.out)]).toEqual([0, 'a.txt\nformatted\n']);
    const kept = await execLine(
      page,
      'git -C work show HEAD:a.txt && git -C work log -1 --format=%s',
    );
    expect(lines(kept.out)).toBe('formatted\nall prepared checked\n');
  } finally {
    await closeOwner(page);
  }
});

test('an inherited terminal shows output as it comes and takes the answer', async ({ page }) => {
  await boot(page);
  try {
    for (const line of ['node asking.cjs', 'node nested.cjs asking.cjs']) {
      // The answer is typed only once the question is on the screen.
      const { exit, out } = await execLineKeys(page, line, [{ after: 'name? ', key: 'Ann\r' }]);
      expect(exit, out).toEqual({ code: 0, signal: null });
      expect(lines(out), line).toBe('ready\nname? Ann\nhello Ann\nstatus 3 null\n');
    }
  } finally {
    await closeOwner(page);
  }
});

test('Ctrl+C ends a program that waits for its child, and the next one runs [fault: orphan]', async ({
  page,
}) => {
  await boot(page);
  try {
    const idle = page.workers().length;
    for (const line of ['node holding.cjs', 'node nested.cjs holding.cjs']) {
      const { exit, out } = await execLineKeys(page, line, [{ after: 'holding', key: '\x03' }]);
      expect(exit, out).toEqual({ code: null, signal: 'SIGINT' });
      expect(out, line).not.toContain('resumed');
      await expect.poll(() => page.workers().length, { timeout: 10_000 }).toBe(idle);
      const next = await execLine(
        page,
        `node -e "console.log(String(require('child_process').execSync('echo again')))"`,
      );
      expect([next.exit, lines(next.out)]).toEqual([0, 'again\n\n']);
    }
  } finally {
    await closeOwner(page);
  }
});
