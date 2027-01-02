// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run `PROBE_OUT=<file> pnpm exec playwright
// test --config playwright.browser-unit.config.ts <it>`: a COI Workbench opens a Vite project and installs its packages,
// an edit by hand in `picocolors`, `npm install` in the terminal; then the same edit and `npm install` again.
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

const DIR = 'node_modules/picocolors';
const edits = {
  'a line in its code': [
    `echo '// user edit' >> ${DIR}/picocolors.js`,
    `grep -c 'user edit' ${DIR}/picocolors.js`,
  ],
  'a field in its package.json': [
    `node -e "const f='./${DIR}/package.json';const j=require(f);j.userField='user edit';fs.writeFileSync(f,JSON.stringify(j))"`,
    `grep -c 'user edit' ${DIR}/package.json`,
  ],
} as const;

test('an edit by hand in a tree the Workbench installed at open', async ({ page }) => {
  test.setTimeout(240_000);
  const lines: string[] = [];
  for (const [edit, [change, look]] of Object.entries(edits)) {
    await gotoHarness(page);
    const files = {
      '/index.html': '<h1>opened</h1>',
      ...registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
    };
    const seen = await page.evaluate(
      async ({ files, change, look }) => {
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
            projects.vite({ id: 'hand-patch', viteVersion: '7.3.6', files }),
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
            return { code, text: text.trim() };
          };
          const state = async () => {
            const names = (await typed('ls -a node_modules')).text;
            const is = (name: string) => (names.includes(name) ? 'there' : 'absent');
            const isEdited = (await typed(look)).text === '1';
            return `stamp ${is('.rifty-install-stamp.json')}, .package-lock.json ${is('.package-lock.json')}, the edit ${isEdited ? 'there' : 'absent'}`;
          };
          const out = [`opened: ${await state()}`];
          for (const time of ['', ' again']) {
            await typed(change);
            out.push(`edited${time}: ${await state()}`);
            const { code, text } = await typed('npm install');
            const all = text.split('\n').map((line) => line.trim());
            const named = all.filter((line) => line.includes('picocolors'));
            out.push(
              `npm install${time}: exit ${code}, its lines with picocolors ${JSON.stringify(named)}, its last line ${JSON.stringify(all.at(-1)?.replace(/ in \d+ms$/, ''))}, ${await state()}`,
            );
          }
          return [...out, `health ${workbench.health.snapshot().disposition}`];
        } finally {
          await workbench.close();
        }
      },
      { files, change, look },
    );
    lines.push(`## ${edit}`, ...seen);
    writeFileSync(process.env.PROBE_OUT!, `${lines.join('\n')}\n`);
  }
  expect(lines).toHaveLength(14);
});
