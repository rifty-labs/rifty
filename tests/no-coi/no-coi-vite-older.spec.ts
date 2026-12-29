// Vite 5 and 6 without cross-origin isolation: `npm install` gives the esbuild their ranges ask for, and
// `vite build` writes what it writes in Node.
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { report, runsInNode, toFiles } from '../browser-unit/native-project.ts';
import { registryLockFile } from '../registry-locks/locks.ts';
import { expect, test } from './fixtures/test.ts';

const root = process.cwd().replaceAll('\\', '/');
const LINES = ['node versions.cjs', 'npm run build', 'cat dist/index.html dist/assets/*'];

for (const { vite, esbuild } of [
  { vite: 5, esbuild: '0.21.5' },
  { vite: 6, esbuild: '0.25.12' },
])
  test(`Vite ${vite} installs esbuild ${esbuild} and builds as in Node`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(180_000);
    const lock = `nocoi-vite-${vite}`;
    const fixtures = join(root, 'tests/no-coi/fixtures/vite-older');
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
      async ({ root, files, lines }) => {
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
          return { install, runs, isolated: crossOriginIsolated };
        } finally {
          sandbox.dispose();
        }
      },
      { root, files, lines: LINES.map(toFiles) },
    );
    expect(observed.install, observed.install.stderr).toMatchObject({ exitCode: 0 });
    expect(observed.isolated).toBe(false);
    const native = await inNode;
    expect(native.map(({ exit }) => exit)).toEqual([0, 0, 0]);
    expect(native[0]?.out).toContain(`${esbuild} `);
    expect(
      observed.runs.map(({ exitCode, out, err }, i) =>
        report(LINES[i] ?? '', exitCode, out, err, '/older'),
      ),
    ).toEqual(native);
  });
