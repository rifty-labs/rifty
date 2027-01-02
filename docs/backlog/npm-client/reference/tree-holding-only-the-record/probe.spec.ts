/**
 * An installed project's `node_modules` emptied of all but rifty's record (`.rifty-install-stamp.json`), then
 * `rmdir` of it or a rename of an empty directory onto it. Paths: a `node` process (`fs.*Sync`) and lines typed in
 * rifty's shell (HOST=coi: the Workbench terminal; HOST=no-coi: the SDK's `project().run`). Each case starts from a
 * fresh `npm install`. Then the same on disk with Node 24 and bash: `node_modules` as npm leaves it (no such record)
 * emptied, and one holding a file of the record's name. One line a case: what `node_modules` lists before the call |
 * the call's answer | whether `node_modules` is there after.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { type Page, test } from '@playwright/test';
import { gotoHarness } from '../../../../../tests/browser-unit/fixtures.ts';
import { withRegistry } from '../../../../../tests/browser-unit/fixtures/npm-express/oracle.ts';
import { registry } from '../../../../../tests/browser-unit/fixtures/npm-tree-removal.ts';
import { registryLockFile } from '../../../../../tests/registry-locks/locks.ts';
import { registryUpstream } from '../../../../../tools/registry/src/registry-mode.ts';

const HOST = process.env.HOST === 'no-coi' ? 'no-coi' : 'coi';
const STAMP = '.rifty-install-stamp.json';

/** `node t.cjs <case> <keep>`: `keep` the name left in node_modules (`-`: none). */
const T = String.raw`
const fs = require('fs');
const [, , op, keep] = process.argv;
const failed = (e) => e.code + (e.syscall ? ' ' + e.syscall : '');
for (const n of fs.readdirSync('node_modules')) if (n !== keep) fs.rmSync('node_modules/' + n, { recursive: true, force: true });
const listed = fs.readdirSync('node_modules').join(',') || 'nothing';
fs.rmSync('t-empty', { recursive: true, force: true });
fs.mkdirSync('t-empty');
let result = 'ok';
try {
  if (op === 'rmdirSync') fs.rmdirSync('node_modules');
  else fs.renameSync('t-empty', 'node_modules');
} catch (e) { result = failed(e); }
console.log('TR lists ' + listed + ' | ' + op + ' ' + result + ' | node_modules ' + (fs.existsSync('node_modules') ? 'there' : 'gone'));
`;

/** Typed: the same, by `rm`, `ls`, `rmdir` and `mv -T`. */
const typed = (op: string, keep: string) => {
  const remove = `for n in $(ls -A node_modules); do [ "$n" = "${keep}" ] || rm -rf "node_modules/$n"; done`;
  const call =
    op === 'rmdir'
      ? 'rmdir node_modules'
      : 'rm -rf t-empty; mkdir t-empty; mv -T t-empty node_modules';
  return `${remove}; L=$(echo $(ls -A node_modules)); ${call} > t-err.txt 2>&1; X=$?; echo "TR lists \${L:-nothing} | ${op} exit $X $(head -n 1 t-err.txt) | node_modules $([ -e node_modules ] && echo there || echo gone)"`;
};

const CASES = (keep: string) => ({
  'node fs.rmdirSync': `node t.cjs rmdirSync ${keep}`,
  'node fs.renameSync of an empty directory onto it': `node t.cjs renameSync ${keep}`,
  'typed rmdir': typed('rmdir', keep),
  'typed mv -T of an empty directory onto it': typed('mv -T', keep),
});
const lineOf = (out: string) =>
  out
    .split('\n')
    .find((text) => text.startsWith('TR '))
    ?.slice(3) ?? `(no line) ${out.replaceAll('\n', ' ').slice(0, 300)}`;

function onNode(): string[] {
  const out: string[] = [];
  for (const [tree, keep] of [
    ["npm's tree (no record of rifty's), all removed", '-'],
    ['a file named .rifty-install-stamp.json kept', STAMP],
  ] as const)
    for (const [name, line] of Object.entries(CASES(keep))) {
      const root = mkdtempSync(join(tmpdir(), 'tree-holding-only-the-record-'));
      try {
        const files = {
          't.cjs': T,
          'package.json': '{"name":"app"}',
          'node_modules/.package-lock.json': '{}',
          'node_modules/leaf/index.js': '1',
          ...(keep === STAMP ? { [`node_modules/${STAMP}`]: '{"version":4}' } : {}),
        };
        for (const [file, text] of Object.entries(files)) {
          mkdirSync(dirname(join(root, file)), { recursive: true });
          writeFileSync(join(root, file), text);
        }
        const run = spawnSync('bash', ['-c', line], { cwd: root, encoding: 'utf8' });
        out.push(`${tree}, ${name}: ${lineOf(run.stdout + run.stderr)}`);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  return out;
}

async function inWorkbench(page: Page, plan: string[]): Promise<string[]> {
  await gotoHarness(page);
  return page.evaluate(
    async ({ files, plan }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects } = await load('/src/browser-unit/workbench-public-entry.ts');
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
          projects.vite({ id: 'tree-holding-only-the-record', viteVersion: '7.3.6', files }),
        );
        const out: string[] = [];
        for (const command of plan) {
          const terminal = session.terminals.open();
          let text = '';
          const detach = terminal.attach((chunk: string) => {
            text += chunk;
          });
          await terminal.run(command).exited;
          detach();
          await terminal.close();
          out.push(text.replaceAll('\r', ''));
        }
        return out;
      } finally {
        await workbench.close();
      }
    },
    {
      files: {
        '/index.html': '<h1>x</h1>',
        ...registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
        '/t.cjs': T,
      },
      plan,
    },
  );
}

async function inSdk(page: Page, plan: string[]): Promise<string[]> {
  let outs: string[] = [];
  const names = { '@scope/tool': '1.0.0', leaf: '1.0.0', plain: '1.0.0' };
  const files = {
    't.cjs': T,
    'package.json': JSON.stringify({ name: 'app', version: '1.0.0', dependencies: names }),
  };
  await withRegistry(registry, async (_dir, origin) => {
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({ url: origin + pathname.slice('/npm-registry'.length) + search });
    });
    await page.goto('/no-coi-harness.html');
    outs = await page.evaluate(
      async ({ root, origin, files, plan }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const s = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: { namespace: 'tree-holding-only-the-record', persistence: 'ephemeral' },
          toolchain: {
            registryOrigin: origin,
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          await s.fs.mkdir('/ss/app', { recursive: true });
          for (const [name, text] of Object.entries(files))
            await s.fs.writeFile(`/ss/app/${name}`, text);
          const out: string[] = [];
          for (const command of plan) {
            const r = await s.project({ root: '/ss/app' }).run(command).completion;
            out.push(`${r.stdout ?? ''}${r.stderr ?? ''}`);
          }
          return out;
        } finally {
          s.dispose();
        }
      },
      { root: process.cwd(), origin: new URL(registryUpstream({})).origin, files, plan },
    );
  });
  return outs;
}

test('a node_modules holding only the record', async ({ page }) => {
  test.setTimeout(1_200_000);
  const cases = Object.entries(CASES(STAMP));
  // Before each case: a fresh install, then what the record holds and what node_modules lists.
  const before = `npm install > /dev/null 2>&1; echo "TR install exit $? | lists" $(ls -A node_modules | wc -l) "entries, the record" $([ -e node_modules/${STAMP} ] && echo there || echo absent)`;
  const plan = cases.flatMap(([, line]) => [before, line]);
  const outs = await (HOST === 'coi' ? inWorkbench(page, plan) : inSdk(page, plan));
  const gnu = execFileSync('cp', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  console.log(
    [
      `# rifty, ${HOST}, HEAD ${head}, ${new Date().toISOString().slice(0, 10)}`,
      ...cases.map(
        ([name], i) =>
          `all but the record removed, ${name}: [${lineOf(outs[2 * i]!)}] ${lineOf(outs[2 * i + 1]!)}`,
      ),
      `# Node ${process.version}, ${gnu}, bash, on disk`,
      ...onNode(),
    ].join('\n'),
  );
});
