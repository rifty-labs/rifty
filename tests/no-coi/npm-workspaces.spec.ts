import { buildNpmImage } from '../../tools/publishing/npm-image.mjs';
import { registryUpstream } from '../../tools/registry/src/registry-mode.ts';
import { PROJECTS, onNode, quiet, said } from '../browser-unit/fixtures/npm-workspaces.ts';
import { expect, test } from './fixtures/test.ts';

// The scripts of a monorepo as npm 11 runs them. COI twin: tests/browser-unit/npm-workspaces.spec.ts.
for (const [name, project] of Object.entries(PROJECTS))
  test(`${name}: npm run at the root, of its members and in one`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'Chromium npm image transport');
    test.setTimeout(120_000);
    const node = onNode(project);
    await page.goto('/no-coi-harness.html');
    await page.context().route('**/npm.bin', (route) => route.fulfill({ body: buildNpmImage() }));
    const outs = await page.evaluate(
      async ({ root, files, lines, registryOrigin }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const sandbox = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { persistence: 'ephemeral' },
          toolchain: {
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
            registryUrl: '/npm-registry',
            registryOrigin,
            npmImageUrl: '/npm.bin',
            npmImageMode: 'fallback',
          },
        });
        try {
          const project = sandbox.project({ root: '/app' });
          for (const [path, text] of Object.entries(files)) await project.fs.writeFile(path, text);
          const outs: string[] = [];
          for (const line of lines) {
            const { stdout, error } = await project.run(`${line}; cat /tmp/said`).completion;
            outs.push(error ? String(error) : stdout);
          }
          return outs;
        } finally {
          sandbox.dispose();
        }
      },
      {
        root: process.cwd(),
        files: project.files,
        lines: project.lines.map(quiet),
        registryOrigin: new URL(registryUpstream({})).origin,
      },
    );
    for (const [index, line] of project.lines.entries())
      expect.soft(said(outs[index] as string, '/app'), line).toEqual(node[index]);
  });
