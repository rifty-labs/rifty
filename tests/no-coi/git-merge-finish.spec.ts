import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootOwner, closeOwner, execLine, writeOwnerFile } from '../browser-unit/fixtures.ts';
import { expect, test } from './fixtures/test.ts';

// Import the same real conflicted index and objects twice. Only Git writes the operation state.
function conflict() {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-merge-'));
  const git = (...args: string[]) =>
    spawnSync(
      'git',
      [
        '-c',
        'user.name=T',
        '-c',
        'user.email=t@example.test',
        '-c',
        'maintenance.auto=false',
        ...args,
      ],
      {
        cwd,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' },
      },
    );
  const run = (...args: string[]) => {
    const out = git(...args);
    expect(out.status, out.stderr).toBe(0);
    return out.stdout.trim();
  };
  try {
    run('init', '-qb', 'main');
    const commit = (word: string) => {
      writeFileSync(join(cwd, 'f'), `${word}\n`);
      run('add', '.');
      run('commit', '-qm', word);
    };
    commit('base');
    run('checkout', '-qb', 'side');
    commit('other');
    run('checkout', 'main');
    commit('ours');
    writeFileSync(join(cwd, 'local'), 'keep\n');
    expect(git('merge', 'side').status).toBe(1);
    const files: Record<string, string> = {};
    for (const entry of readdirSync(cwd, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue;
      const path = join(entry.parentPath, entry.name);
      const name = path.slice(cwd.length + 1).replaceAll('\\', '/');
      if (!name.startsWith('.git/hooks/')) files[name] = readFileSync(path).toString('base64');
    }
    const seed = `const fs = require('node:fs'), path = require('node:path');
for (const d of ['finish', 'abort']) for (const [p, data] of Object.entries(${JSON.stringify(files)})) {
  const name = path.join(d, p);
  fs.mkdirSync(path.dirname(name), { recursive: true });
  fs.writeFileSync(name, Buffer.from(data, 'base64'));
}`;
    return { seed, parents: run('rev-parse', 'main', 'side').split('\n').join(' ') };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

for (const coi of [true, false]) {
  test(`resolve or abort a merge left by Git (COI ${coi})`, async ({ page }) => {
    const { seed, parents } = conflict();
    const line = [
      'node seed.cjs',
      'cd finish',
      'echo resolved > f',
      'git add f',
      'git merge --continue',
      'git log -1 --format=%P',
      'test ! -e .git/MERGE_HEAD',
      'cd ../abort',
      'git merge --abort',
      'test ! -e .git/MERGE_HEAD',
      'cat f local',
    ].join(' && ');
    await page.goto(
      coi
        ? `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`
        : '/no-coi-harness.html',
    );
    expect(await page.evaluate(() => crossOriginIsolated)).toBe(coi);
    const run = async () => {
      if (coi) {
        await bootOwner(page, {
          workspaceId: 'merge-finish',
          template: 'hidden-empty',
          persistence: 'ephemeral',
        });
        try {
          await writeOwnerFile(page, '/scratch/seed.cjs', seed);
          return await execLine(page, line);
        } finally {
          await closeOwner(page);
        }
      }
      return page.evaluate(
        async ({ root, seed, line }) => {
          const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
          const box = await createSandbox({
            requireCrossOriginIsolation: false,
            skipServiceWorker: true,
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            },
          });
          try {
            await box.fs.mkdir('/repo', { recursive: true });
            await box.fs.writeFile('/repo/seed.cjs', seed);
            const result = await box.project({ root: '/repo' }).run(line).completion;
            return { exit: result.exitCode, out: result.stdout + result.stderr };
          } finally {
            box.dispose();
          }
        },
        { root: process.cwd(), seed, line },
      );
    };
    const result = await run();
    expect(result.exit, result.out).toBe(0);
    expect(result.out.replaceAll('\r\n', '\n').trimEnd()).toContain(`${parents}\nours\nkeep`);
  });
}
