/**
 * A copy of an installed project's directory, four ways into three kinds of target, in rifty (HOST: the
 * Workbench or the no-COI SDK) and in Node and GNU cp over a tree of the same shape. Prints one line a cell.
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
const RECORD = 'node_modules/.rifty-install-stamp.json';
const WAYS = ['fs.cpSync', 'fs.cp', 'fs.promises.cp', 'cp -r'];
const TARGETS = ['new directory', 'project without a record', 'installed project'];
const SOURCES = { 'app.js': 'a', 'lib/util.js': 'l', 'src/main.js': 's', 'zz.txt': 'z' };

/** `node copy.cjs <way> <source> <target>`: copies (`held`: does not), prints what the target holds. */
const COPY = `
const fs = require('fs');
const path = require('path');
const [, , way, source, target] = process.argv;
if (way === 'look')
  return console.log('LOOK target record ' + (fs.existsSync(path.join(source, '${RECORD}')) ? 'yes' : 'no'));
const walk = (dir, prefix = '') => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory()
    ? [prefix + entry.name + '/', ...walk(path.join(dir, entry.name), prefix + entry.name + '/')]
    : [prefix + entry.name]);
const copied = (name) => {
  try {
    const [from, to] = [source, target].map((root) => fs.lstatSync(path.join(root, name)));
    if (from.isSymbolicLink() || from.isDirectory())
      return from.isSymbolicLink() === to.isSymbolicLink() && from.isDirectory() === to.isDirectory();
    return fs.readFileSync(path.join(source, name)).equals(fs.readFileSync(path.join(target, name)));
  } catch { return false; }
};
const report = (result) => {
  const all = walk(source);
  const got = all.filter(copied);
  const has = (name) => name + (got.includes(name) ? ' yes' : ' no');
  const packages = (names) => names.filter((name) => /^node_modules\\/[^.]/.test(name)).length;
  console.log('COPY ' + [result, got.length + ' of ' + all.length + ' entries',
    packages(got) + ' of ' + packages(all) + ' in packages',
    has('package.json'), has('src/main.js'), has('${RECORD}')].join('; '));
};
const failed = (error) => error.code + ' ' + error.syscall;
const options = { recursive: true };
if (way === 'held') report(process.argv[5]);
else if (way === 'fs.cpSync') {
  let result = 'ok';
  try { fs.cpSync(source, target, options); } catch (error) { result = failed(error); }
  report(result);
} else if (way === 'fs.cp') fs.cp(source, target, options, (error) => report(error ? failed(error) : 'ok'));
else fs.promises.cp(source, target, options).then(() => 'ok', failed).then(report);
`;

const cells = (project: string, base: string) =>
  TARGETS.flatMap((kind, k) =>
    WAYS.map((way, w) => {
      const target = `${base}/${k}-${w}/p`;
      const made =
        k === 0
          ? `mkdir -p ${base}/${k}-${w}`
          : `mkdir -p ${target}/node_modules/own; echo own > ${target}/node_modules/own/index.js; echo '{"name":"other","version":"1.0.0"}' > ${target}/package.json`;
      const from = k === 0 ? project : `${project}/.`;
      const copy =
        way === 'cp -r'
          ? `cp -r ${from} ${target}; node copy.cjs held ${project} ${target} "exit $?"`
          : `node copy.cjs ${way} ${project} ${target}`;
      const install = k === 2 ? `cd ${target} && npm install; cd ${project}; ` : '';
      const look = `node copy.cjs look ${target}; `;
      return { name: `${way} → ${kind}`, made, install, copy: look + copy };
    }),
  );
/** What the target had before, then what the copy gave. */
const line = (out: string) =>
  out
    .split('\n')
    .filter((text) => /^(LOOK|COPY) /.test(text))
    .map((text) => text.slice(5))
    .join('; ') || out;

function onNode(): string[] {
  const root = mkdtempSync(join(tmpdir(), 'project-copy-'));
  try {
    const project = join(root, 'app');
    const files = {
      ...SOURCES,
      'copy.cjs': COPY,
      'package.json': '{"name":"app"}',
      [RECORD]: '{}',
      'node_modules/leaf/index.js': '1',
    };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(project, name)), { recursive: true });
      writeFileSync(join(project, name), text);
    }
    return cells(project, join(root, 'out')).map(({ name, made, install, copy }) => {
      // An installed target: npm leaves no record of rifty's, so one is put there.
      const record = install ? `echo '{"other":1}' > ${install.split(' ')[1]}/${RECORD}; ` : '';
      const run = spawnSync('bash', ['-c', `${made}; ${record}${copy}`], {
        cwd: project,
        encoding: 'utf8',
      });
      return `${name}: ${line(run.stdout)}`;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function inWorkbench(page: Page): Promise<string[]> {
  await gotoHarness(page);
  const files = Object.fromEntries(
    Object.entries({ ...SOURCES, 'copy.cjs': COPY }).map(([n, t]) => [`/${n}`, t]),
  );
  const outs = await page.evaluate(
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
          projects.vite({ id: 'project-copy', viteVersion: '7.3.6', files }),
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
        ...files,
      },
      plan: cells('/home/project', '/tmp/out').map((c) => `${c.made}; ${c.install}${c.copy}`),
    },
  );
  return cells('/home/project', '/tmp/out').map(({ name }, i) => `${name}: ${line(outs[i]!)}`);
}

async function inSdk(page: Page): Promise<string[]> {
  let outs: string[] = [];
  const names = { '@scope/tool': '1.0.0', leaf: '1.0.0', plain: '1.0.0' };
  const files = {
    ...SOURCES,
    'copy.cjs': COPY,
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
          storage: { namespace: 'project-copy', persistence: 'ephemeral' },
          toolchain: {
            registryOrigin: origin,
            registryUrl: '/npm-registry',
            workerUrl: `/@fs${root}/packages/workbench/src/workers/no-coi-toolchain-worker.ts`,
          },
        });
        try {
          for (const dir of ['lib', 'src']) await s.fs.mkdir(`/ss/app/${dir}`, { recursive: true });
          for (const [name, text] of Object.entries(files))
            await s.fs.writeFile(`/ss/app/${name}`, text);
          const out: string[] = [];
          for (const command of ['npm install', ...plan])
            out.push((await s.project({ root: '/ss/app' }).run(command).completion).stdout);
          return out.slice(1);
        } finally {
          s.dispose();
        }
      },
      {
        root: process.cwd(),
        origin: new URL(registryUpstream({})).origin,
        files,
        plan: cells('/ss/app', '/ss/out').map((c) => `${c.made}; ${c.install}${c.copy}`),
      },
    );
  });
  return cells('/ss/app', '/ss/out').map(({ name }, i) => `${name}: ${line(outs[i]!)}`);
}

test('a copy of a project directory', async ({ page }) => {
  const lines = await (HOST === 'coi' ? inWorkbench(page) : inSdk(page));
  const gnu = execFileSync('cp', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  console.log(
    [
      `# rifty, ${HOST}, guard of ${process.env.GUARD ?? 'this tree'}`,
      ...lines,
      `# Node ${process.version}, ${gnu}`,
      ...onNode(),
    ].join('\n'),
  );
});
