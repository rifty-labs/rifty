import { readFileSync } from 'node:fs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { bootOwner, closeOwner, execLine, writeOwnerFile } from '../browser-unit/fixtures.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

test('create-t3-app selects the global branch before it creates a repository (COI)', async ({
  page,
}) => {
  // The CLI checks for updates even in CI. Replay the registry's latest tag beside the lock.
  await page
    .context()
    .route('**/-/package/create-t3-app/dist-tags', (route) =>
      route.fulfill({ json: { latest: '7.40.0' } }),
    );
  await page.goto(
    `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`,
  );
  await bootOwner(page, {
    workspaceId: 'create-t3-git',
    template: 'hidden-empty',
    persistence: 'ephemeral',
    registryOrigin: new URL(registryUpstream({})).origin,
  });
  try {
    const files = {
      'package.json': readFileSync(
        new URL('../registry-locks/bu-create-t3-git/package.json', import.meta.url),
        'utf8',
      ),
      ...registryLockFile('package-lock.json', 'bu-create-t3-git'),
    };
    for (const [name, text] of Object.entries(files))
      await writeOwnerFile(page, `/scratch/${name}`, text);
    const run = async (line: string) => {
      const { exit, out } = await execLine(page, line);
      expect(exit, out).toBe(0);
      return out.trim();
    };
    await run('npm install --ignore-scripts');
    await run('git config --global init.defaultBranch trunk');
    // Workbench has already initialized its starter. Inside it the CLI asks about nesting a repo.
    const cwd = await run('pwd');
    const out = await run(
      `cd /tmp && node ${cwd}/node_modules/create-t3-app/dist/index.js demo --CI --noInstall --appRouter --trpc`,
    );
    expect(await run('cat /tmp/demo/.git/HEAD'), out).toBe('ref: refs/heads/trunk');
  } finally {
    await closeOwner(page);
  }
});

test('global identity persists across SDK reloads within one namespace (no COI)', async ({
  page,
}) => {
  const run = async (namespace: string, lines: string[]) =>
    page.evaluate(
      async ({ root, namespace, lines }) => {
        const { createSandbox } = (await import(
          `/@fs${root}/packages/rifty/src/index.ts`
        )) as typeof import('../../packages/rifty/src/index.ts');
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          skipServiceWorker: true,
          storage: { namespace, persistence: 'required' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          const out = [];
          for (const [i, line] of lines.entries()) {
            const dir = `/repo-${i}`;
            await sandbox.fs.mkdir(dir, { recursive: true });
            const result = await sandbox.project({ root: dir }).run(line).completion;
            out.push([result.exitCode, result.stdout, result.stderr]);
          }
          await sandbox.fs.flush();
          return out;
        } finally {
          sandbox.dispose();
        }
      },
      { root: process.cwd(), namespace, lines },
    );
  await page.goto('/no-coi-harness.html');
  expect(await page.evaluate(() => crossOriginIsolated)).toBe(false);
  const query = 'git config --global user.name';
  expect(
    await run('git-user-a', [
      'git config --global user.name Ada && git config --global user.email ada@example.invalid && git config --global init.defaultBranch trunk',
      'git init -q && git commit -qm first --allow-empty && cat .git/HEAD && git log -1 --format=%an/%ae',
    ]),
  ).toEqual([
    [0, '', ''],
    [0, 'ref: refs/heads/trunk\nAda/ada@example.invalid\n', ''],
  ]);
  await page.reload();
  expect(await run('git-user-a', [query, 'git log -1 --format=%cn/%ce'])).toEqual([
    [0, 'Ada\n', ''],
    [0, 'Ada/ada@example.invalid\n', ''],
  ]);
  expect(await run('git-user-b', [query])).toEqual([[1, '', '']]);
});

// Both the lifecycle script and the explicit script launch a real child. No sync API needed.
for (const coi of [true, false]) {
  test(`npm install and npm run see the terminal's global identity (COI ${coi})`, async ({
    page,
  }) => {
    const files = {
      'package.json': JSON.stringify({
        name: 'identity',
        private: true,
        scripts: { postinstall: 'node identity.cjs installed', check: 'node identity.cjs checked' },
      }),
      'identity.cjs': `require('node:child_process').execFile('git',['config','user.name'],(error,out)=>{
      if(error)throw error;
      require('node:fs').writeFileSync(process.argv[2],out);
    });`,
    };
    const line =
      'git config --global user.name Ada && npm install && npm run check && cat installed checked';
    await page.goto(
      coi
        ? `http://localhost:${process.env.RIFTY_NO_COI_ORACLE_PORT ?? 5412}/unit-harness.html`
        : '/no-coi-harness.html',
    );
    if (coi) {
      await bootOwner(page, {
        workspaceId: 'git-user-scripts',
        template: 'hidden-empty',
        persistence: 'ephemeral',
      });
      try {
        for (const [file, text] of Object.entries(files))
          await writeOwnerFile(page, `/scratch/${file}`, text);
        const { exit, out } = await execLine(page, line);
        expect(exit, out).toBe(0);
        expect(out.replaceAll('\r\n', '\n')).toContain('Ada\nAda\n');
      } finally {
        await closeOwner(page);
      }
    } else {
      const result = await page.evaluate(
        async ({ root, files, line }) => {
          const { createSandbox } = (await import(
            `/@fs${root}/packages/rifty/src/index.ts`
          )) as typeof import('../../packages/rifty/src/index.ts');
          const s = await createSandbox({
            requireCrossOriginIsolation: false,
            serviceWorkerUrl: '/sw.js',
            storage: { persistence: 'ephemeral' },
            toolchain: {
              workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
              registryUrl: '/npm-registry',
            },
          });
          try {
            const project = s.project({ root: '/repo' });
            for (const [file, text] of Object.entries(files))
              await project.fs.writeFile(file, text);
            return await project.run(line).completion;
          } finally {
            s.dispose();
          }
        },
        { root: process.cwd(), files, line },
      );
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout).toContain('Ada\nAda\n');
    }
  });
}
