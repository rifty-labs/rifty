/**
 * A write of `package.json` (and of `other.json` beside it) into a directory whose `node_modules` is a link: to the
 * `node_modules` of the installed project, or to an ordinary directory. The directory is outside the project
 * (`/tmp/…`) or inside it (`<project>/sub…`). Three paths: `fs.writeFileSync` of a `node` process, `cp` as `sh -c`
 * of a `node` process (`execSync`), `cp` and `>` typed in rifty's shell (HOST=coi: the Workbench terminal; HOST=no-coi:
 * the SDK's `project().run`). No install runs meanwhile. Then the same lines in bash over Node 24 and GNU cp on disk.
 * Prints one line a cell: what the write answered | whether the file is there after | the record of the project whose
 * `node_modules` the link names (an ordinary directory: this project's) before → after.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { type Page, test } from '@playwright/test';
import { gotoHarness } from '../../../../../tests/browser-unit/fixtures.ts';
import { withRegistry } from '../../../../../tests/browser-unit/fixtures/npm-express/oracle.ts';
import { registry } from '../../../../../tests/browser-unit/fixtures/npm-tree-removal.ts';
import { registryLockFile } from '../../../../../tests/registry-locks/locks.ts';
import { registryUpstream } from '../../../../../tools/registry/src/registry-mode.ts';

const HOST = process.env.HOST === 'no-coi' ? 'no-coi' : 'coi';
const RECORD = 'node_modules/.rifty-install-stamp.json';

/** `node w.cjs <op> <path> <record> [result | source of shcp] [before]`. */
const W = String.raw`
const fs = require('fs');
const [, , op, p, record, result, before] = process.argv;
const state = () => { try { const j = JSON.parse(fs.readFileSync(record, 'utf8')); return j.durability ? 'durability=' + j.durability : 'no durability'; } catch (e) { return 'absent ' + e.code; } };
const failed = (e) => e.code + (e.syscall ? ' ' + e.syscall : '');
if (op === 'state') console.log(state());
else if (op === 'write') { try { fs.writeFileSync(p, '{"name":"x"}\n'); console.log('ok'); } catch (e) { console.log(failed(e)); } }
else if (op === 'shcp') { try { require('child_process').execSync('cp ' + result + ' ' + p, { stdio: 'pipe' }); console.log('exit 0'); } catch (e) { console.log(e.status === undefined ? 'threw ' + (e.code || e.name) + ': ' + e.message.split('\n')[0].slice(0, 100) : 'exit ' + e.status + ' ' + String(e.stderr).split('\n')[0]); } }
else if (op === 'look') { const after = state(); console.log('WB ' + result + ' | file ' + (fs.existsSync(p) ? 'there' : 'not there') + ' | record ' + (after === before ? 'same (' + after + ')' : before + ' -> ' + after)); }
`;

const OPS = {
  'node fs.writeFileSync': (f: string) => `X=$(node ~W write ${f} ~R)`,
  'node execSync cp (sh -c)': (f: string) => `X=$(node ~W shcp ${f} ~R ~S)`,
  'typed cp': (f: string) => `cp ~S ${f} > ~E 2>&1; X="exit $? $(head -n 1 ~E | head -c 160)"`,
  'typed >': (f: string) =>
    `{ echo '{}' > ${f}; } > ~E 2>&1; X="exit $? $(head -n 1 ~E | head -c 160)"`,
} as const;

interface Cell {
  readonly name: string;
  readonly line: string;
}

/** Where `node_modules` of the directory points; `relative`: the link's text is relative to the directory. */
const LINKS: Record<
  string,
  {
    to: (project: string, scratch: string, n: number) => string;
    relative?: true;
  }
> = {
  "this project's node_modules": { to: (project) => `${project}/node_modules` },
  "this project's node_modules, relative link": {
    to: (project) => `${project}/node_modules`,
    relative: true,
  },
  "another installed project's node_modules (p2, no packages)": {
    to: (_p, scratch) => `${scratch}/p2/node_modules`,
  },
  "a nested installed project's node_modules (b, this project's packages)": {
    to: (project) => `${project}/b/node_modules`,
  },
  "a nested installed project's node_modules (b, this project's packages), relative link": {
    to: (project) => `${project}/b/node_modules`,
    relative: true,
  },
  'an ordinary directory': { to: (_p, scratch, n) => `${scratch}/plain${n}` },
};
/**
 * Two other projects, installed by `npm install` in rifty's shell (on Node: a record put there): `p2` outside, no
 * dependencies; `b` inside this project, with its `package.json` and `package-lock.json`.
 */
const setup = (project: string, scratch: string, onNode: boolean) =>
  [
    `mkdir -p ${scratch}/p2 ${project}/b && echo '{"name":"p2","version":"1.0.0"}' > ${scratch}/p2/package.json && echo '{"name":"src"}' > ${scratch}/src.json`,
    ...(onNode
      ? [
          `mkdir -p ${scratch}/p2/node_modules ${project}/b/node_modules && echo '{"version":4}' > ${scratch}/p2/${RECORD} && echo '{"version":4}' > ${project}/b/${RECORD}`,
        ]
      : [
          `(cd ${scratch}/p2 && npm install > /dev/null 2>&1; echo "p2 npm install exit $?")`,
          `cp ${project}/package.json ${project}/package-lock.json ${project}/b/ && (cd ${project}/b && npm install > /dev/null 2>&1; echo "b npm install exit $?")`,
        ]),
    `echo "p2:" $(ls -A ${scratch}/p2/node_modules)`,
    `echo "b: $(ls -A ${project}/b/node_modules | wc -l) entries, $(ls -A ${project}/b/node_modules | grep stamp)"`,
  ].join('; ');

/** `project`: the installed project's root; `scratch`: a directory outside it. */
const cells = (project: string, scratch: string): Cell[] => {
  const out: Cell[] = [];
  const places = {
    'outside the project': `${scratch}/d`,
    'inside the project': `${project}/sub`,
  };
  for (const [where, base] of Object.entries(places))
    for (const [link, { to, relative }] of Object.entries(LINKS))
      for (const maker of ['ln -s', 'node fs.symlinkSync'])
        for (const [op, fragment] of Object.entries(OPS))
          for (const file of ['package.json', 'other.json']) {
            const n = out.length;
            const dir = `${base}${n}`;
            const target = to(project, scratch, n);
            const text = relative ? posix.relative(dir, target) : target;
            const link_ =
              maker === 'ln -s'
                ? `ln -s ${text} ${dir}/node_modules`
                : `node -e "fs.symlinkSync('${text}', '${dir}/node_modules')"`;
            const made = `mkdir -p ${dir} ${link === 'an ordinary directory' ? target : ''} && ${link_}`;
            const path = `${dir}/${file}`;
            const line = [
              made,
              'B=$(node ~W state - ~R)',
              fragment(path),
              `node ~W look ${path} ~R "$X" "$B"`,
            ]
              .join('; ')
              .replaceAll('~W', `${project}/w.cjs`)
              .replaceAll(
                '~R',
                `${link === 'an ordinary directory' ? project : dirname(target)}/${RECORD}`,
              )
              .replaceAll('~S', `${scratch}/src.json`)
              .replaceAll('~E', `${scratch}/e${n}.txt`);
            out.push({
              name: `${where}, node_modules → ${link}, by ${maker}, ${op}, ${file}`,
              line,
            });
          }
  // `y<n>` in this project, `node_modules` → `../b/node_modules`, the write's path relative to the project (cwd): the
  // directory and the link made by a `node` process (as the review of #2347), or only the directory.
  for (const maker of ['node fs.mkdirSync + fs.symlinkSync', 'node fs.mkdirSync, ln -s'])
    for (const [op, fragment] of Object.entries(OPS))
      for (const file of ['package.json', 'other.json']) {
        const n = out.length;
        const made =
          maker === 'node fs.mkdirSync, ln -s'
            ? `node -e "fs.mkdirSync('y${n}')" && ln -s ../b/node_modules y${n}/node_modules`
            : `node -e "fs.mkdirSync('y${n}'); fs.symlinkSync('../b/node_modules', 'y${n}/node_modules')"`;
        const path = `y${n}/${file}`;
        const line = [
          made,
          'B=$(node ~W state - ~R)',
          fragment(path),
          `node ~W look ${path} ~R "$X" "$B"`,
        ]
          .join('; ')
          .replaceAll('~W', `${project}/w.cjs`)
          .replaceAll('~R', `${project}/b/${RECORD}`)
          .replaceAll('~S', `${scratch}/src.json`)
          .replaceAll('~E', `${scratch}/e${n}.txt`);
        out.push({
          name: `cwd the project, y/node_modules → ../b/node_modules, ${maker}, ${op}, y/${file}`,
          line,
        });
      }
  return out;
};
const lineOf = (out: string) =>
  out
    .split('\n')
    .find((text) => text.startsWith('WB '))
    ?.slice(3) ?? `(no line) ${out.replaceAll('\n', ' ').slice(0, 300)}`;

function onNode(): string[] {
  const root = mkdtempSync(join(tmpdir(), 'write-beside-linked-tree-'));
  try {
    const project = join(root, 'app');
    const files = {
      'w.cjs': W,
      'package.json': '{"name":"app"}',
      [RECORD]: '{"version":4}',
      'node_modules/leaf/index.js': '1',
    };
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(project, name)), { recursive: true });
      writeFileSync(join(project, name), text);
    }
    const scratch = join(root, 'tmp');
    mkdirSync(scratch);
    spawnSync('bash', ['-c', setup(project, scratch, true)], { cwd: project });
    return cells(project, scratch).map(({ name, line }) => {
      const run = spawnSync('bash', ['-c', line], {
        cwd: project,
        encoding: 'utf8',
      });
      return `${name}: ${lineOf(run.stdout + run.stderr)}`;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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
          projects.vite({
            id: 'write-beside-linked-tree',
            viteVersion: '7.3.6',
            files,
          }),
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
        '/w.cjs': W,
      },
      plan,
    },
  );
}

async function inSdk(page: Page, plan: string[]): Promise<string[]> {
  let outs: string[] = [];
  const names = { '@scope/tool': '1.0.0', leaf: '1.0.0', plain: '1.0.0' };
  const files = {
    'w.cjs': W,
    'package.json': JSON.stringify({
      name: 'app',
      version: '1.0.0',
      dependencies: names,
    }),
  };
  await withRegistry(registry, async (_dir, origin) => {
    await page.context().route('**/npm-registry/**', (route) => {
      const { pathname, search } = new URL(route.request().url());
      return route.continue({
        url: origin + pathname.slice('/npm-registry'.length) + search,
      });
    });
    await page.goto('/no-coi-harness.html');
    outs = await page.evaluate(
      async ({ root, origin, files, plan }) => {
        const { createSandbox } = await import(`/@fs${root}/packages/rifty/src/index.ts`);
        const s = await createSandbox({
          requireCrossOriginIsolation: false,
          serviceWorkerUrl: '/sw.js',
          storage: {
            namespace: 'write-beside-linked-tree',
            persistence: 'ephemeral',
          },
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
          for (const command of ['npm install', ...plan]) {
            const r = await s.project({ root: '/ss/app' }).run(command).completion;
            out.push(`${r.stdout ?? ''}${r.stderr ?? ''}`);
          }
          return out.slice(1);
        } finally {
          s.dispose();
        }
      },
      {
        root: process.cwd(),
        origin: new URL(registryUpstream({})).origin,
        files,
        plan,
      },
    );
  });
  return outs;
}

test('a write beside a node_modules link', async ({ page }) => {
  test.setTimeout(1_200_000);
  const project = HOST === 'coi' ? '/home/project' : '/ss/app';
  const plan = cells(project, '/tmp/wb');
  const lines = [setup(project, '/tmp/wb', false), ...plan.map((c) => c.line)];
  const [made, ...outs] = await (HOST === 'coi' ? inWorkbench(page, lines) : inSdk(page, lines));
  const gnu = execFileSync('cp', ['--version'], { encoding: 'utf8' }).split('\n')[0];
  const head = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim();
  console.log(
    [
      `# rifty, ${HOST}, HEAD ${head}, ${new Date().toISOString().slice(0, 10)}`,
      `the other projects: ${made!.replaceAll('\n', ' ').trim()}`,
      ...plan.map(({ name }, i) => `${name}: ${lineOf(outs[i]!)}`),
      `# Node ${process.version}, ${gnu}, bash, on disk`,
      ...onNode(),
    ].join('\n'),
  );
});
