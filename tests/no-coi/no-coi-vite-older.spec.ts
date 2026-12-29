// Vite 5, 6 and 7 without cross-origin isolation: `npm install` gives the esbuild and lightningcss asked
// for, and `vite build` writes what it writes in Node. Tailwind 4 ends it by name: its scanner needs threads.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { report, runsInNode, toFiles } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LINES = ['node versions.cjs', 'npm run build', 'cat dist/index.html dist/assets/*'];

for (const { title, lock, project, installed, refused } of [
  {
    title: 'Vite 5 installs esbuild 0.21.5 and builds as in Node',
    lock: 'nocoi-vite-5',
    project: 'vite-older',
    installed: '0.21.5 ',
  },
  {
    title: 'Vite 6 installs esbuild 0.25.12 and builds as in Node',
    lock: 'nocoi-vite-6',
    project: 'vite-older',
    installed: '0.25.12 ',
  },
  {
    title: 'Vite 7 with lightningcss 1.33.0 writes the CSS of Node, Tailwind 4 is refused by name',
    lock: 'nocoi-vite-7-tailwind',
    project: 'vite-css',
    installed: '7.3.8 1.33.0 4.3.5 4.3.5',
    refused: 'npx vite build --config tailwind.config.js',
  },
])
  test(title, async ({ page, baseURL }) => {
    test.setTimeout(180_000);
    const fixtures = join(root, 'tests/no-coi/fixtures', project);
    const files: Record<string, string> = {
      ...registryLockFile('package-lock.json', lock),
      'package.json': await readFile(
        join(root, 'tests/registry-locks', lock, 'package.json'),
        'utf8',
      ),
    };
    for (const name of await readdir(fixtures))
      files[name] = await readFile(join(fixtures, name), 'utf8');
    const inNode = runsInNode(files, LINES, baseURL);

    await page.goto('/no-coi-harness.html');
    const observed = await page.evaluate(
      async ({ root, files, lines, refused }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            registryUrl: '/npm-registry',
          },
        });
        try {
          const project = sandbox.project({ root: '/older' });
          for (const [name, text] of Object.entries(files)) await project.fs.writeFile(name, text);
          const install = await project.run('npm install').completion;
          const runs = [];
          for (const line of lines) {
            const { exitCode } = await project.run(line).completion;
            const out = await project.fs.readFile('out.txt', 'utf8');
            runs.push({ exitCode, out, err: await project.fs.readFile('err.txt', 'utf8') });
          }
          const refusal = refused ? await project.run(refused).completion : undefined;
          return { install, runs, refusal, isolated: crossOriginIsolated };
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, lines: LINES.map(toFiles), refused },
    );
    expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
    expect(observed.isolated).toBe(false);
    const native = await inNode;
    expect(native.map(({ exit }) => exit)).toEqual([0, 0, 0]);
    expect(native[0]?.out).toContain(installed);
    expect(
      observed.runs.map(({ exitCode, out, err }, i) =>
        report(LINES[i] ?? '', exitCode, out, err, '/older'),
      ),
    ).toEqual(native);
    if (refused) {
      // ADR-0747 §5: a named gap ends the command, with no status of the program's own.
      expect(observed.refusal).toMatchObject({
        status: 'failed',
        exitCode: null,
        error: { feature: 'worker_threads.Worker.shared-memory' },
      });
      expect(observed.refusal?.stderr).toContain(
        'Not implemented: worker_threads.Worker.shared-memory',
      );
    }
  });
