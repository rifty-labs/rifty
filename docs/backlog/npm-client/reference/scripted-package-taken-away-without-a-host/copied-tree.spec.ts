// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run `PROBE_OUT=<file> pnpm exec playwright
// test --config playwright.browser-unit.config.ts <it>`: a COI Workbench, a Vite project and a second one in its directory `a`,
// both installed by `npm install` in the terminal; `a` gets an edit in a package and a package of its own, its `node_modules` is
// copied over the project's, then the project is opened again. Who copies: a line of the terminal, or a program (`node`).
import { writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

const COPY = 'cp -r a/node_modules .';
const OPTIONS = "'a/node_modules', 'node_modules', { recursive: true }";
const CASES = [
  ['terminal', COPY],
  ['execSync', COPY],
  ['spawn', COPY],
  ['fs.cpSync', OPTIONS],
  ['fs.promises.cp', OPTIONS],
] as const;
const PROGRAM = `const [, , how] = process.argv;
const cp = require('node:child_process');
const fs = require('node:fs');
const ways = {
  execSync: () => { try { cp.execSync('${COPY}', { stdio: 'pipe' }); return 'exit 0'; } catch (error) { return 'exit ' + error.status; } },
  spawn: () => new Promise((done) => cp.spawn('cp', ['-r', 'a/node_modules', '.']).on('close', (code) => done('exit ' + code))),
  'fs.cpSync': () => { try { fs.cpSync(${OPTIONS}); return 'ok'; } catch (error) { return error.code; } },
  'fs.promises.cp': () => fs.promises.cp(${OPTIONS}).then(() => 'ok', (error) => error.code),
};
Promise.resolve(ways[how]()).then((end) => console.log(end));
`;
const SEED =
  "npm install; mkdir a; cp package.json package-lock.json a/; cd a; npm install; echo '// of a' >> node_modules/picocolors/picocolors.js; mkdir node_modules/mine; echo '{}' > node_modules/mine/package.json";
const LOOK =
  'grep -c "of a" node_modules/picocolors/picocolors.js; ls node_modules | grep -c "^mine$"; ls -a node_modules | grep -c rifty-install-stamp';

test("another project's tree copied over the project's, then an open", async ({ page }) => {
  test.setTimeout(600_000);
  const lines: string[] = [];
  for (const [i, [how, what]] of CASES.entries()) {
    await gotoHarness(page);
    const line = await page.evaluate(
      async ({ lock, how, id, COPY, PROGRAM, SEED, LOOK }) => {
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
        const files = { '/index.html': '<h1>opened</h1>', '/copy.cjs': PROGRAM, ...lock };
        const definition = projects.vite({ id, viteVersion: '7.3.6', files });
        let session = await workbench.openProject(definition);
        const typed = async (text: string) => {
          const terminal = session.terminals.open();
          let out = '';
          const detach = terminal.attach((chunk) => {
            out += chunk;
          });
          const { code } = await terminal.run(text).exited;
          detach();
          await terminal.close();
          return { code, out: out.trim() };
        };
        const state = async () => {
          const [edit, mine, record] = (await typed(LOOK)).out
            .split(/\s+/)
            .map((n) => (n === '0' ? 'absent' : 'there'));
          return `the edit ${edit}, the package of a ${mine}, the record ${record}`;
        };
        try {
          await typed(SEED);
          const before = await state();
          const ran = await typed(how === 'terminal' ? COPY : `node copy.cjs ${how}`);
          const end = how === 'terminal' ? `exit ${ran.code}` : ran.out;
          const after = await state();
          await session.close();
          session = await workbench.openProject(definition);
          const { disposition, issues } = workbench.health.snapshot();
          return `before: ${before} | ${end} | ${after} | opened: ${await state()}, ${disposition}, issues ${issues.length}`;
        } finally {
          await workbench.close();
        }
      },
      {
        lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
        ...{ how, id: `copied-${i}`, COPY, PROGRAM, SEED, LOOK },
      },
    );
    lines.push(`${how}: ${what} | ${line}`);
    writeFileSync(process.env.PROBE_OUT!, `${lines.join('\n')}\n`);
  }
  expect(lines).toHaveLength(CASES.length);
});
