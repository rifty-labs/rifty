// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run `PROBE_OUT=<file> pnpm exec playwright
// test --config playwright.browser-unit.config.ts <it>`: a COI Workbench, a Vite project, `npm install` in the terminal,
// an edit by hand in a package and a file of one's own in `node_modules`, one call, then the project opened again.
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

const CALLS = [
  'true',
  'mkdir -p node_modules',
  'touch node_modules',
  `node -e "fs.utimesSync('node_modules', 1, 1)"`,
  `node -e "fs.mkdirSync('e'); try { fs.renameSync('e', 'node_modules') } catch (e) { console.log(e.code) }"`,
  'mkdir -p /home/project',
  `node -e "fs.mkdirSync('node_modules', { recursive: true })"`,
  `node -e "fs.mkdirSync('/home/project', { recursive: true })"`,
  `node -e "fs.mkdirSync('e'); fs.cpSync('e', 'node_modules', { recursive: true })"`,
];
const EDIT =
  "echo '// user edit' >> node_modules/picocolors/picocolors.js; echo mine > node_modules/mine.txt";
const LOOK =
  'grep -c "user edit" node_modules/picocolors/picocolors.js; ls node_modules | grep -c mine.txt; ls -a node_modules | grep -c rifty-install-stamp';

test('one call at an installed tree, then an open', async ({ page }) => {
  test.setTimeout(600_000);
  const lines: string[] = [];
  for (const [i, call] of CALLS.entries()) {
    await gotoHarness(page);
    lines.push(
      await page.evaluate(
        async ({ lock, call, id, EDIT, LOOK }) => {
          const load = (url: string) => import(/* @vite-ignore */ url);
          const {
            openWorkbench,
            projects,
          }: typeof import('../../packages/workbench/src/index.ts') = await load(
            '/src/browser-unit/workbench-public-entry.ts',
          );
          const { workbenchViteHostAssets: assets } = await load(
            '/src/browser-unit/workbench-vite-host-assets.ts',
          );
          const workbench = await openWorkbench({
            deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
            packageAcquisition: { registryUrl: '/npm-registry' },
            storage: { persistence: 'required', namespace: id },
          });
          const files = { '/index.html': '<h1>opened</h1>', ...lock };
          const definition = projects.vite({ id, viteVersion: '7.3.6', files });
          let session = await workbench.openProject(definition);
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
            const [edit, mine, record] = (await typed(LOOK)).text
              .split(/\s+/)
              .map((n) => (n === '0' ? 'absent' : 'there'));
            return `the edit ${edit}, mine.txt ${mine}, the record ${record}`;
          };
          try {
            await typed('npm install');
            await typed(EDIT);
            const { code, text } = await typed(call);
            const after = await state();
            await session.close();
            session = await workbench.openProject(definition);
            return `${call} | exit ${code}${text ? ` ${text}` : ''} | ${after} | opened: ${await state()}, ${workbench.health.snapshot().disposition}`;
          } finally {
            await workbench.close();
          }
        },
        {
          lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
          ...{ call, id: `open-${i}`, EDIT, LOOK },
        },
      ),
    );
    writeFileSync(process.env.PROBE_OUT!, `${lines.join('\n')}\n`);
  }
  expect(lines).toHaveLength(CALLS.length);
});
