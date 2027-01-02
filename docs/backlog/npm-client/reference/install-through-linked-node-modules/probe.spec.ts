// Probe, not a lane row; under a minute. Copy to `tests/browser-unit/`, then
// `PROBE_OUT=<file> pnpm exec playwright test --config playwright.browser-unit.config.ts <its name>`.
// A COI Workbench, a Vite 7.3.6 project its open installed; `node` makes `node_modules` a link to a directory of the
// project; the page loaded again and the project opened; then lines typed. npm beside it: `npm.sh`.
import { appendFileSync } from 'node:fs';
import { type Page, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

const LINKS: Readonly<Record<string, string>> = {
  'a directory with the tree': `node -e "fs.renameSync('node_modules','real');fs.symlinkSync('real','node_modules')"`,
  'an empty directory': `rm -rf node_modules && node -e "fs.mkdirSync('real');fs.symlinkSync('real','node_modules')"`,
};
/** What `node_modules` is, and what is in the directory the link led to. */
const LOOK = `node -e "const t=(f)=>{try{return f()}catch(e){return e.code}};console.log('node_modules '+t(()=>fs.lstatSync('node_modules').isSymbolicLink()?'a link':'a directory')+', real '+t(()=>fs.readdirSync('real').filter(n=>n[0]!=='.').length+' entries'))"`;
const by = (call: string) =>
  `node -e "try{${call};console.log('done')}catch(e){console.log(e.message)}"`;
const LINES = [
  'npm install',
  'rm -rf node_modules',
  'mv node_modules away',
  by("fs.unlinkSync('node_modules')"),
  by("fs.rmSync('node_modules',{recursive:true})"),
  'npm install',
];
const run = (page: Page, id: string, lines: readonly string[]) =>
  page.evaluate(
    async ({ id, lines, LOOK, lock }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: '/npm-registry' },
        storage: { persistence: 'required', namespace: id },
      });
      const session = await workbench.openProject(
        projects.vite({
          id,
          viteVersion: '7.3.6',
          files: { '/index.html': '<h1>x</h1>', ...lock },
        }),
      );
      const { usage = 0, quota = 0 } = await navigator.storage.estimate();
      const { disposition, issues } = workbench.health.snapshot();
      const out = [
        `opened: ${[disposition, ...issues.map(({ summary }) => summary)].join(' ')} (storage: ${Math.round(usage / 1e6)} of ${Math.round(quota / 1e6)} MB)`,
      ];
      const typed = async (line: string) => {
        const terminal = session.terminals.open();
        let text = '';
        terminal.attach((chunk) => {
          text += chunk;
        });
        const { code } = await terminal.run(line).exited;
        await terminal.close();
        return `exit ${code} ${text.replaceAll('\r', '').trim().split('\n').at(-1)}`;
      };
      for (const line of lines) {
        const answer = await typed(line);
        out.push(`${line}: ${answer}\n    then ${(await typed(LOOK)).slice(7)}`);
      }
      await session.close();
      await workbench.close();
      return out;
    },
    { id, lines, LOOK, lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev') },
  );

test('npm install where node_modules is a link', async ({ page }) => {
  test.setTimeout(240_000);
  for (const [to, call] of Object.entries(LINKS)) {
    const id = `linked-${Date.now().toString(36)}`;
    await gotoHarness(page);
    await run(page, id, [call]);
    await gotoHarness(page);
    const out = await run(page, id, LINES);
    appendFileSync(
      process.env.PROBE_OUT!,
      `node_modules is a link to ${to}\n  ${out.join('\n  ')}\n`,
    );
  }
});
