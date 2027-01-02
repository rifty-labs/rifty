// Probe, not a lane row. Copy to tests/browser-unit/, run `CALLS=$PWD/<this dir>/calls PACKAGES=sharp@0.34.3,...
// RIFTY_REGISTRY=live PROBE_OUT=<file> pnpm exec playwright test --config playwright.browser-unit.config.ts <it>`: a COI
// Workbench, its terminal types `npm install` (the package is an optional one of a Vite project, its script runs), then
// `node works.cjs`: one call of the package, from `calls/`. Not its whole API. The same calls on Node: `works-node.sh`.
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

test('one call of each package', async ({ page }) => {
  const ids = process.env.PACKAGES!.split(',');
  test.setTimeout(ids.length * 120_000);
  const lines: string[] = [];
  let works = 0;
  for (const id of ids) {
    const at = id.lastIndexOf('@');
    const name = id.slice(0, at);
    const call = `${process.env.CALLS}/${name.replace('@', '').replace('/', '-')}.cjs`;
    await gotoHarness(page);
    const files = {
      '/index.html': '<h1>opened</h1>',
      '/package.json': JSON.stringify({
        ...{ name: 'app', version: '1.0.0', optionalDependencies: { [name]: id.slice(at + 1) } },
      }),
      '/works.cjs': readFileSync(call, 'utf8'),
      ...registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
    };
    const seen = await page.evaluate(
      async ({ files, name }) => {
        const load = (url: string) => import(/* @vite-ignore */ url);
        const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
          await load('/src/browser-unit/workbench-public-entry.ts');
        const { workbenchViteHostAssets: assets } = await load(
          '/src/browser-unit/workbench-vite-host-assets.ts',
        );
        const workbench = await openWorkbench({
          deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
          packageAcquisition: { registryUrl: '/npm-registry' },
          storage: { persistence: 'ephemeral' },
        });
        try {
          const session = await workbench.openProject(
            projects.vite({ id: 'works', viteVersion: '7.3.6', files }),
          );
          const typed = async (line: string) => {
            const terminal = session.terminals.open();
            let text = '';
            const detach = terminal.attach((chunk) => {
              text += chunk;
            });
            const { code } = await terminal.run(line).exited;
            detach();
            await terminal.close();
            return { code, text };
          };
          const install = await typed('npm install');
          const isThere = await session.files
            .readFile(`/node_modules/${name}/package.json`)
            .then(Boolean, () => false);
          const { code, text } = await typed('node works.cjs');
          return { install: install.code, isThere, code, text };
        } finally {
          await workbench.close();
        }
      },
      { files, name },
    );
    const said = seen.text.split('\n').find((line) => /WORKS|Error/.test(line)) ?? '';
    if (seen.code === 0 && said.startsWith('WORKS')) works++;
    lines.push(
      `${id} | npm install: exit ${seen.install}, ${seen.isThere ? 'there' : 'absent'} | node works.cjs: exit ${seen.code}, ${said.trim().slice(0, 160)}`,
    );
    const total = `one call of each package works: ${works} of ${lines.length}`;
    writeFileSync(process.env.PROBE_OUT!, `${[...lines, total].join('\n')}\n`);
  }
  expect(lines).toHaveLength(ids.length);
});
