// Probe, not a lane row (it would pin the gap). Copy to tests/browser-unit/, run `PROBE_OUT=<file> pnpm exec playwright
// test --config playwright.browser-unit.config.ts <it>`: a COI Workbench, a project rifty installed, then pnpm 11.5.2 (a
// guest), an edit by hand in a package, a new session (the page loaded again), the next installers; after each step
// the tree against the same commands on Node with npm and the same pnpm. The public Workbench opens Vite projects only: a
// stand-in package of that name. Small packages: a version conflict, a bin; no workspaces, no peers; one run of each way.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { type RequestListener, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { type Page, expect, test } from '@playwright/test';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { gotoHarness } from './fixtures.ts';
import { setup } from './fixtures/npm-express/scenario.ts';

const UPSTREAM = 'https://registry.npmjs.org';
const says = (name: string, needs?: string) =>
  `module.exports = '${name}'${needs ? ` + ' > ' + require('${needs}')` : ''};\n`;
const PACKAGES: Readonly<Record<string, { readonly fields?: object; readonly js: string }>> = {
  'top@1.0.0': {
    fields: { bin: { top: 'index.js' }, dependencies: { inner: '^1.0.0' } },
    js: says('top 1', 'inner'),
  },
  'other@1.0.0': { fields: { dependencies: { inner: '^2.0.0' } }, js: says('other 1', 'inner') },
  'added@1.0.0': { fields: { dependencies: { inner: '^1.0.0' } }, js: says('added 1', 'inner') },
  'inner@1.0.0': { js: says('inner 1') },
  'inner@2.0.0': { js: says('inner 2') },
  'vite@7.3.6': { js: says('vite stand-in') },
};
const published = Object.entries(PACKAGES).map(([key, { fields, js }]) => {
  const [name = '', version = ''] = key.split('@');
  const manifest = { name, version, main: 'index.js', ...fields };
  const members = Object.entries({
    'package.json': JSON.stringify(manifest),
    'index.js': js,
  }).flatMap(([path, text]) => {
    const body = new TextEncoder().encode(text);
    return [buildHeader(`package/${path}`, body.length, '0', { mode: 0o644 }), padToBlock(body)];
  });
  const tarball = gzipSync(concat(...members, TAR_TRAILER));
  return {
    name,
    version,
    manifest,
    tarball,
    path: `/${name}/-/${name}-${version}.tgz`,
    integrity: `sha512-${createHash('sha512').update(tarball).digest('base64')}`,
  };
});
const PUBLISHED = '2020-01-01T00:00:00.000Z';
const registry: RequestListener = (request, response) => {
  response.setHeader('access-control-allow-origin', '*');
  response.setHeader('access-control-allow-headers', '*');
  response.setHeader('cross-origin-resource-policy', 'cross-origin');
  if (request.method === 'OPTIONS') return response.end();
  const path = decodeURIComponent((request.url ?? '/').split('?')[0] ?? '');
  const file = published.find((entry) => entry.path === path);
  if (file) return response.end(file.tarball);
  const versions = published.filter(({ name }) => path === `/${name}`);
  if (versions.length === 0) return response.writeHead(404).end('{"error":"Not found"}');
  // The guest asks npmjs, mapped here; Node asks this address itself.
  const base = request.headers['sec-fetch-mode'] ? UPSTREAM : `http://${request.headers.host}`;
  response.setHeader('content-type', 'application/json');
  response.end(
    JSON.stringify({
      name: versions[0]?.name,
      modified: PUBLISHED,
      time: Object.fromEntries(versions.map(({ version }) => [version, PUBLISHED])),
      'dist-tags': { latest: versions.at(-1)?.version },
      versions: Object.fromEntries(
        versions.map(({ version, manifest, path: at, integrity }) => [
          version,
          { ...manifest, dist: { tarball: base + at, integrity } },
        ]),
      ),
    }),
  );
};

const MAIN =
  "for (const name of Object.keys(require('./package.json').dependencies)) console.log(name + ': ' + require(name));\n";
const WORKSPACE = 'updateNotifier: false\nfetchMinSpeedKiBps: 0\nfetchWarnTimeoutMs: 3600000\n';
/** `node run.cjs npm|pnpm <words>`: a terminal's `npm`, pnpm's own file. */
const RUN = `const [, , by, ...words] = process.argv;
const cp = require('node:child_process');
const env = { ...process.env, CI: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false' };
const done = (error, stdout, stderr) => console.log('RUN ' + JSON.stringify({ code: error ? (error.code ?? error.signal) : 0, output: stdout + stderr }));
if (by === 'npm') cp.exec('npm ' + words.join(' '), { env }, done);
else cp.execFile(process.execPath, [process.env.PNPM || '/tmp/pnpm/bin/pnpm.mjs', ...words], { env }, done);
`;
/** The tree by path (pnpm's two state files and the bins by presence), pnpm's lock, what \`require\` finds. */
const STATE = `const fs = require('node:fs');
const cp = require('node:child_process');
const text = (path) => { try { return fs.readFileSync(path, 'utf8').replaceAll(process.env.ORIGIN || '<none>', '${UPSTREAM}'); } catch { return null; } };
const tree = {};
const walk = (dir) => {
  for (const name of fs.readdirSync(dir).sort()) {
    const at = dir + '/' + name;
    const stat = fs.lstatSync(at);
    // rifty's own; npm's hidden lock names the directory the project is in.
    if (name === '.rifty-install-stamp.json' || at === 'node_modules/.package-lock.json') continue;
    if (stat.isSymbolicLink()) tree[at] = '-> ' + fs.readlinkSync(at);
    else if (stat.isDirectory()) { tree[at] = 'directory'; walk(at); }
    else tree[at] = /\\.modules\\.yaml$|workspace-state|\\.bin\\//.test(at) ? 'file' : text(at);
  }
};
walk('node_modules');
const record = text('node_modules/.rifty-install-stamp.json');
const program = cp.spawnSync(process.execPath, ['main.cjs'], { encoding: 'utf8' });
console.log('STATE ' + JSON.stringify({ tree, pnpmLock: text('pnpm-lock.yaml'), manifest: text('package.json'), program: program.status + ' ' + program.stdout,
  record: record === null ? 'absent' : JSON.parse(record).durability ?? 'trusted' }));
`;
const ADD = `node -e "const fs=require('fs');const j=JSON.parse(fs.readFileSync('package.json'));j.dependencies.added='1.0.0';fs.writeFileSync('package.json',JSON.stringify(j,null,2)+String.fromCharCode(10))"`;
/** A file of one's own at the root of the tree; it has its own column, outside the count of paths. */
const MINE = 'node_modules/mine.txt';
const LINES: Readonly<Record<string, string>> = {
  'pnpm install, typed, CI=true': 'CI=true node ${PNPM:-/tmp/pnpm/bin/pnpm.mjs} install',
  'pnpm install, typed': 'node ${PNPM:-/tmp/pnpm/bin/pnpm.mjs} install',
  'add a dependency to package.json': ADD,
  'edit a package': `echo '// USER EDIT' >> node_modules/top/index.js; echo mine > ${MINE}`,
};
const REOPEN = 'open again';

interface State {
  readonly tree: Readonly<Record<string, string>>;
  readonly pnpmLock: string | null;
  readonly manifest: string;
  readonly program: string;
  readonly record: string;
}
interface Row {
  readonly step: string;
  readonly code?: unknown;
  readonly output?: string;
  readonly health?: unknown;
  readonly state: State;
}
const tagged = (output: string, tag: string) => {
  const line = output.split('\n').find((text) => text.startsWith(tag));
  if (!line) throw new Error(`no ${tag}in: ${output.slice(0, 600)}`);
  return JSON.parse(line.slice(tag.length));
};

/** Steps on one side: `npm …`/`pnpm …`, a name of `LINES`, `REOPEN`. */
async function take(
  steps: readonly string[],
  line: (text: string) => Promise<string>,
  files: { readonly run: string; readonly state: string },
  reopen?: () => Promise<unknown>,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (const step of steps) {
    let ran = {};
    if (step === REOPEN) ran = { health: await reopen?.() };
    else if (LINES[step]) {
      const output = await line(`${LINES[step]}; echo "exit $?"`);
      ran = { code: Number(/exit (\d+)\s*$/.exec(output)?.[1]), output };
    } else ran = tagged(await line(`node ${files.run} ${step}`), 'RUN ');
    rows.push({ step, ...ran, state: tagged(await line(`node ${files.state}`), 'STATE ') });
  }
  return rows;
}

/** The public Workbench over `origin`, its project open; `globalThis.line` runs one in a terminal. */
const open = (page: Page, origin: string, id: string) =>
  page.evaluate(
    async ({ origin, id, UPSTREAM, MAIN, WORKSPACE }) => {
      const load = (url: string) => import(/* @vite-ignore */ url);
      const { openWorkbench, projects }: typeof import('../../packages/workbench/src/index.ts') =
        await load('/src/browser-unit/workbench-public-entry.ts');
      const { workbenchViteHostAssets: assets } = await load(
        '/src/browser-unit/workbench-vite-host-assets.ts',
      );
      const workbench = await openWorkbench({
        deployment: { ...assets, serviceWorker: { url: '/sw.js', scope: '/' } },
        packageAcquisition: { registryUrl: origin, registryOrigin: UPSTREAM },
        storage: { persistence: 'required', namespace: id },
      });
      const session = await workbench.openProject(
        projects.vite({
          id,
          viteVersion: '7.3.6',
          dependencies: { top: '1.0.0', other: '1.0.0' },
          files: {
            '/index.html': '<h1>x</h1>',
            '/main.cjs': MAIN,
            '/pnpm-workspace.yaml': WORKSPACE,
          },
        }),
      );
      Object.assign(globalThis, {
        session,
        line: async (text: string) => {
          const terminal = session.terminals.open();
          let out = '';
          const detach = terminal.attach((chunk: string) => {
            out += chunk;
          });
          await terminal.run(text).exited;
          detach();
          await terminal.close();
          return out.replaceAll('\r', '');
        },
        end: async () => {
          await session.close();
          await workbench.close();
        },
      });
      return workbench.health.snapshot();
    },
    { origin, id, UPSTREAM, MAIN, WORKSPACE },
  );
type Held = {
  readonly session: { readonly files: { writeFile(...args: unknown[]): Promise<unknown> } };
  readonly line: (text: string) => Promise<string>;
  readonly end: () => Promise<void>;
};
const line = (page: Page, text: string) =>
  page.evaluate((text) => (globalThis as unknown as Held).line(text), text);
const end = (page: Page) => page.evaluate(() => (globalThis as unknown as Held).end());

/** `steps` after an `npm install`, in rifty and on Node. */
async function pnpmReopened(
  page: Page,
  id: string,
  steps: readonly string[],
): Promise<{ readonly rifty: readonly Row[]; readonly node: readonly Row[] }> {
  const dir = mkdtempSync(join(tmpdir(), 'pnpm-reopen-'));
  const server = createServer(registry);
  try {
    await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    cpSync(resolve('tests/node_modules/pnpm'), join(dir, 'package'), {
      recursive: true,
      dereference: true,
    });
    await gotoHarness(page);
    const { unpack, url } = await setup(page, dir, '');
    await open(page, origin, id);
    await page.evaluate(
      async ({ texts, url }) => {
        const { files } = (globalThis as unknown as Held).session;
        const created = { expectedVersion: null };
        for (const [path, text] of Object.entries(texts))
          await files.writeFile(path, new TextEncoder().encode(text), created);
        const pnpm = new Uint8Array(await (await fetch(url)).arrayBuffer());
        await files.writeFile('/pnpm.bin', pnpm, created);
      },
      { texts: { '/unpack.cjs': unpack, '/run.cjs': RUN, '/state.cjs': STATE }, url },
    );
    await line(
      page,
      'node unpack.cjs pnpm.bin /tmp/pnpm && mv run.cjs state.cjs /tmp/ && rm -rf unpack.cjs pnpm.bin app inspect.cjs',
    );
    const all = ['npm install', ...steps];
    const rifty = await take(
      all,
      (text) => line(page, text),
      { run: '/tmp/run.cjs', state: '/tmp/state.cjs' },
      async () => {
        await end(page);
        await page.reload();
        await gotoHarness(page);
        return open(page, origin, id);
      },
    );
    await end(page);

    const app = join(dir, 'tree');
    mkdirSync(app);
    for (const [name, text] of Object.entries({
      'tree/package.json': rifty[0]?.state.manifest ?? '',
      'tree/main.cjs': MAIN,
      'tree/pnpm-workspace.yaml': WORKSPACE,
      'run.cjs': RUN,
      'state.cjs': STATE,
    }))
      writeFileSync(join(dir, name), text);
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      TMPDIR: dir,
      ORIGIN: origin,
      PNPM: join(dir, 'package/bin/pnpm.mjs'),
      npm_config_registry: `${origin}/`,
      pnpm_config_registry: `${origin}/`,
    };
    const node = await take(
      all,
      (text) =>
        new Promise((done) => {
          execFile('bash', ['-c', text], { cwd: app, env, maxBuffer: 1 << 26 }, (_, out, err) =>
            done(out + err),
          );
        }),
      { run: '../run.cjs', state: '../state.cjs' },
    );
    return { rifty, node };
  } finally {
    server.close();
    server.closeAllConnections();
    rmSync(dir, { recursive: true, force: true });
  }
}

const asNode = ({ record: _, ...state }: State) => state;
/** Paths of the tree where the two differ. */
const differing = (a: State, b: State) =>
  [...new Set([...Object.keys(a.tree), ...Object.keys(b.tree)])]
    .filter((path) => path !== MINE && a.tree[path] !== b.tree[path])
    .sort();
/** Whether the edit is in the file `require('top')` loads (pnpm's store may hold another). */
const editLoads = ({ tree }: State) => {
  const top = tree['node_modules/top'] ?? '';
  const dir = top.startsWith('-> ') ? top.slice(3) : 'top';
  return tree[`node_modules/${dir}/index.js`]?.includes('USER EDIT') === true;
};

/** The files of the tree the edit is in, loaded or not. */
const editedFiles = ({ tree }: State) =>
  Object.keys(tree)
    .filter((path) => tree[path]?.includes('USER EDIT'))
    .join(' ') || 'no file';
/** The exit code, and pnpm's line that it had nothing to do. */
const ending = ({ code, output }: Row) =>
  code === undefined
    ? '-'
    : `exit ${code}${/^Already up to date$/m.test(output ?? '') ? ', "Already up to date"' : ''}`;

const AFTER = ['edit a package', REOPEN];
const WAYS: readonly (readonly string[])[] = [
  ['pnpm install', ...AFTER, 'pnpm install', 'npm install'],
  ['pnpm install', ...AFTER, 'npm install', 'pnpm install'],
  ['add a dependency to package.json', 'pnpm install', ...AFTER, 'npm install', 'pnpm install'],
  ['pnpm add added@1.0.0', ...AFTER, 'npm install', 'pnpm install'],
  // The terminal starts pnpm's own file itself; above, a program does, with CI=true (`run.cjs`, to take its output apart).
  ['pnpm install, typed, CI=true', ...AFTER, 'pnpm install, typed, CI=true'],
  ['pnpm install, typed', ...AFTER, 'pnpm install, typed'],
];
test('pnpm over a tree rifty installed, then an open', async ({ page }) => {
  test.setTimeout(600_000);
  const lines: string[] = [];
  for (const [i, steps] of WAYS.entries()) {
    const { rifty, node } = await pnpmReopened(page, `way-${i}`, steps);
    lines.push(
      '',
      'step | its end | record | tree: paths not as on Node | the edit in a package | the edit is in | mine.txt | the rest',
    );
    for (const [k, row] of rifty.entries()) {
      const { step, state, health } = row;
      const native = node[k]!.state;
      const both = (a: string, b: string) => (a === b ? a : `${a}, Node: ${b}`);
      const [here = '', there = ''] = [state, native].map((s) => (editLoads(s) ? 'loads' : 'none'));
      const rest = (s: typeof state) => JSON.stringify({ ...asNode(s), tree: undefined });
      lines.push(
        [
          step,
          both(ending(row), ending(node[k]!)),
          state.record,
          differing(state, native).length,
          both(here, there),
          both(editedFiles(state), editedFiles(native)),
          both(state.tree[MINE] ? 'there' : 'absent', native.tree[MINE] ? 'there' : 'absent'),
          `${rest(state) === rest(native) ? 'as Node' : 'not as Node'}${health ? `; health ${(health as { disposition: string }).disposition}` : ''}`,
        ].join(' | '),
      );
    }
    writeFileSync(process.env.PROBE_OUT!, `${lines.join('\n').trim()}\n`);
  }
  expect(lines.length).toBeGreaterThan(WAYS.length);
});
