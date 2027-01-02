// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run `PROBE_OUT=<file> pnpm exec playwright
// test --config playwright.browser-unit.config.ts <it>`: a COI Workbench, a Vite project, `npm install` in the terminal; then
// calls that leave `node_modules` and the project's directory where they are, each by a program (`node`, a process of
// its own) or typed in the terminal; beside each, the same under Node and bash here. rifty's install again before
// the next one where the record went.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

/** `T`: the target's path; the scratch directory `s` holds an empty `e`, `f` with a file, a file `h`. */
const PROGRAM = [
  "writeFileSync(T, 'x')",
  'mkdirSync(T)',
  'mkdirSync(T, { recursive: true })',
  'rmdirSync(T)',
  "renameSync('s/e', T)",
  "renameSync('s/f', T)",
  "renameSync('s/h', T)",
  "renameSync('s/none', T)",
  "copyFileSync('s/h', T)",
  "symlinkSync('nowhere', T)",
  'utimesSync(T, 1, 1)',
  'chmodSync(T, 0o755)',
];
const TYPED = ['mkdir T', 'mkdir -p T', 'touch T', 'echo x > T', 'chmod 755 T'];
const SCRATCH = 'rm -rf s; mkdir -p s/e s/f; echo a > s/f/a; echo h > s/h';
const ASK = 'try { eval(process.argv[2]); console.log("ok"); } catch (e) { console.log(e.code); }';
const CALLS = ['node_modules', 'the project'].flatMap((target) => [
  ...PROGRAM.map((call) => ({ by: 'node', call, target })),
  ...TYPED.map((call) => ({ by: 'typed', call, target })),
]);
const lineOf = ({ by, call, target }: (typeof CALLS)[number], project: string) => {
  const path = target === 'the project' ? project : 'node_modules';
  return by === 'node'
    ? `node ask.cjs ${JSON.stringify(`require('fs').${call.replace('T', `'${path}'`)}`)}`
    : `${call.replace('T', path)} > s/out 2>&1; echo "exit $?"`;
};

test('calls that leave the tree where it is', async ({ page }) => {
  test.setTimeout(900_000);
  await gotoHarness(page);
  const here = await page.evaluate(
    async ({ lock, asks, ASK, SCRATCH }) => {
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
          projects.vite({
            id: 'calls',
            viteVersion: '7.3.6',
            files: { '/index.html': '<h1>opened</h1>', '/ask.cjs': ASK, ...lock },
          }),
        );
        const typed = async (line: string) => {
          const terminal = session.terminals.open();
          let text = '';
          const detach = terminal.attach((chunk) => {
            text += chunk;
          });
          await terminal.run(line).exited;
          detach();
          await terminal.close();
          return text.trim();
        };
        const isThere = async () =>
          (await typed('ls -a node_modules | grep -c rifty-install-stamp')) === '1';
        const out: string[] = [];
        for (const ask of asks) {
          if (!(await isThere())) await typed('npm install');
          await typed(SCRATCH);
          const answer = await typed(ask);
          out.push(
            `${answer.replaceAll('\n', ' ')}, the record ${(await isThere()) ? 'there' : 'gone'}`,
          );
        }
        return out;
      } finally {
        await workbench.close();
      }
    },
    {
      lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
      asks: CALLS.map((call) => lineOf(call, '/home/project')),
      ASK,
      SCRATCH,
    },
  );
  const dir = mkdtempSync(join(tmpdir(), 'calls-'));
  const project = join(dir, 'app');
  let isLost = 0;
  let count = 0;
  const lines = CALLS.map((call, i) => {
    rmSync(project, { recursive: true, force: true });
    mkdirSync(join(project, 'node_modules/pkg'), { recursive: true });
    writeFileSync(join(project, 'ask.cjs'), ASK);
    const tree = statSync(join(project, 'node_modules')).ino;
    const bash = (line: string) =>
      execFileSync('bash', ['-c', line], { cwd: project, encoding: 'utf8' }).trim();
    bash(SCRATCH);
    const native = bash(lineOf(call, project));
    const stays = statSync(join(project, 'node_modules')).ino === tree;
    count += stays ? 1 : 0;
    if (stays && here[i]?.endsWith('gone')) isLost += 1;
    return `${call.by} | ${call.call} | ${call.target} | ${native}, the tree ${stays ? 'stays' : 'goes'} | ${here[i]}`;
  });
  rmSync(dir, { recursive: true, force: true });
  lines.unshift(
    `calls after which Node has its tree: ${count}; of them the record is gone here: ${isLost}`,
    'by | the call | T | Node | here',
  );
  writeFileSync(process.env.PROBE_OUT!, `${lines.join('\n')}\n`);
  expect(here).toHaveLength(CALLS.length);
});
