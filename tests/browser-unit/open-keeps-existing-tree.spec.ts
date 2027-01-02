/**
 * An open leaves an existing `node_modules` as it is, as a machine does: the user installs (owner's decision,
 * 2027-01-02; ADR-0635 Corrections). It installs where there is none, or an empty one. A COI Workbench, a Vite 7.3.6
 * project, its tree from the first open or from `npm install`; an edit in a package and a file of one's own in
 * `node_modules`; one state made in the terminal; the page loaded again and the project opened.
 */
import { execFileSync } from 'node:child_process';
import { expect, test } from '@playwright/test';
import { registryLockFile } from '../registry-locks/locks.ts';
import { gotoHarness } from './fixtures.ts';

const PJ = `node -e "const j=JSON.parse(fs.readFileSync('package.json','utf8'));`;
const MARK =
  "echo '// user edit' >> node_modules/picocolors/picocolors.js; echo mine > node_modules/mine.txt";
/** The tree (every path, its bytes or link), the mark, the record, what loads. */
const LOOK = `node -e "
const p=require('path'),c=require('crypto'),h=c.createHash('sha256');
const walk=(d)=>{let l;try{l=fs.readdirSync(d).sort()}catch(e){h.update(d+':'+e.code);return}
for(const n of l){const f=p.join(d,n),s=fs.lstatSync(f);h.update(f);
if(s.isSymbolicLink())h.update('->'+fs.readlinkSync(f));else if(s.isDirectory())walk(f);else h.update(fs.readFileSync(f))}};
walk('node_modules');
const r=(f)=>{try{return fs.readFileSync(f,'utf8')}catch(e){return null}};
const s=r('node_modules/.rifty-install-stamp.json');
const load=(n)=>{try{require(require.resolve(n,{paths:[process.cwd()]}));return 'loads'}catch(e){return e.code}};
console.log(JSON.stringify({tree:h.digest('hex').slice(0,16),edit:(r('node_modules/picocolors/picocolors.js')||'').includes('user edit'),
mine:r('node_modules/mine.txt')!==null,record:s===null?'absent':(JSON.parse(s).durability||'trusted'),
picocolors:load('picocolors'),crossEnv:load('cross-env/package.json')}))"`;

interface Seen {
  readonly tree: string;
  readonly edit: boolean;
  readonly mine: boolean;
  readonly record: string;
  readonly picocolors: string;
  readonly crossEnv: string;
}
interface Phase {
  readonly health: string;
  readonly made?: { readonly code: number; readonly text: string };
  readonly seen: Seen;
}

/** `tree`: who made the tree; `call`: the state; `cut`: the page goes at the call's first line of output. */
async function reopened(
  page: import('@playwright/test').Page,
  id: string,
  how: { readonly tree: 'open' | 'npm install'; readonly call: string; readonly cut?: true },
): Promise<{ readonly before: Phase; readonly after: Phase }> {
  const run = (phase: 'before' | 'after') =>
    page.evaluate(
      async ({ lock, id, MARK, LOOK, how, phase }) => {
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
            files: { '/index.html': '<h1>opened</h1>', ...lock },
          }),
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
        const look = async () => JSON.parse((await typed(LOOK)).text.split('\n').at(-1) ?? '');
        const health = () => {
          const { disposition, issues } = workbench.health.snapshot();
          return issues.length === 0 ? disposition : `${disposition} ${JSON.stringify(issues)}`;
        };
        if (phase === 'after') {
          const out = { health: health(), seen: await look() };
          await workbench.close();
          return out;
        }
        if (how.tree === 'npm install') await typed('npm install');
        await typed(MARK);
        if (how.cut) {
          const terminal = session.terminals.open();
          await new Promise<void>((resolve) => {
            terminal.attach((chunk) => {
              if (chunk.includes('npm')) resolve();
            });
            void terminal.run(how.call);
          });
          // The page goes now, as a closed tab.
          return { health: health(), seen: { tree: '', edit: true, mine: true, record: '?' } };
        }
        const made = await typed(how.call);
        const out = { health: health(), made, seen: await look() };
        await session.close();
        await workbench.close();
        return out;
      },
      {
        lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev'),
        id,
        MARK,
        LOOK,
        how,
        phase,
      },
    ) as Promise<Phase>;
  await gotoHarness(page);
  const before = await run('before');
  if (how.cut) await page.goto('about:blank');
  await gotoHarness(page);
  return { before, after: await run('after') };
}

const LOCK = () => registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev');
const name = () => `keep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

// Node runs a program over the tree on disk; nothing reads it at an open. Each state: the tree stays byte for byte.
const KEPT: Readonly<
  Record<string, { readonly tree: 'open' | 'npm install'; readonly call: string }>
> = {
  'the install record removed': { tree: 'open', call: 'rm node_modules/.rifty-install-stamp.json' },
  'a field added to package.json': {
    tree: 'open',
    call: `${PJ}j.description='x';fs.writeFileSync('package.json',JSON.stringify(j,null,2))"`,
  },
  'a dependency the tree has added to package.json': {
    tree: 'open',
    call: `${PJ}j.dependencies={...j.dependencies,picocolors:'^1.1.1'};fs.writeFileSync('package.json',JSON.stringify(j,null,2))"`,
  },
  'package-lock.json written again with other bytes': {
    tree: 'open',
    call: `node -e "fs.writeFileSync('package-lock.json',JSON.stringify(JSON.parse(fs.readFileSync('package-lock.json','utf8'))))"`,
  },
  'mkdir -p node_modules': { tree: 'open', call: 'mkdir -p node_modules' },
  'node_modules copied away and back': {
    tree: 'open',
    call: 'cp -r node_modules /tmp/nm; rm -rf node_modules && cp -r /tmp/nm node_modules',
  },
  // The calls of `docs/backlog/npm-client/refused-rename-onto-tree-drops-record.md`, over a tree of `npm install`.
  'touch node_modules': { tree: 'npm install', call: 'touch node_modules' },
  'fs.utimesSync of node_modules': {
    tree: 'npm install',
    call: `node -e "fs.utimesSync('node_modules', 1, 1)"`,
  },
  'a refused rename onto node_modules': {
    tree: 'npm install',
    call: `node -e "fs.mkdirSync('e'); try { fs.renameSync('e', 'node_modules') } catch (e) { console.log(e.code) }"`,
  },
  'mkdir -p of the project root': { tree: 'npm install', call: 'mkdir -p /home/project' },
  'fs.mkdirSync of node_modules, recursive': {
    tree: 'npm install',
    call: `node -e "fs.mkdirSync('node_modules', { recursive: true })"`,
  },
  'fs.cpSync of an empty directory onto node_modules': {
    tree: 'npm install',
    call: `node -e "fs.mkdirSync('e'); fs.cpSync('e', 'node_modules', { recursive: true })"`,
  },
};

for (const [state, how] of Object.entries(KEPT)) {
  test(`an open leaves the tree as it is: ${state}`, async ({ page }) => {
    test.setTimeout(240_000);
    const { before, after } = await reopened(page, name(), how);
    const why = JSON.stringify({ before, after });
    expect(before.seen.edit && before.seen.mine, why).toBe(true);
    expect(after.seen.tree, why).toBe(before.seen.tree);
    expect(after.seen, why).toMatchObject({ edit: true, mine: true, picocolors: 'loads' });
    expect(after.health, why).toBe('healthy');
  });
}

test('an open leaves the tree an install left when the page went', async ({ page }) => {
  test.setTimeout(240_000);
  const { after } = await reopened(page, name(), {
    tree: 'npm install',
    call: 'rm -rf node_modules/picocolors/README.md && npm install',
    cut: true,
  });
  const why = JSON.stringify(after);
  // What the install made before the page went is on disk; the open adds nothing and vouches for nothing.
  expect(after.seen, why).toMatchObject({ edit: true, mine: true });
  expect(after.seen.record, why).not.toBe('trusted');
  expect(after.health, why).toBe('healthy');
});

test('an open does not install a package package.json names and the tree lacks', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { before, after } = await reopened(page, name(), {
    tree: 'open',
    call: `${PJ}j.dependencies={...j.dependencies,'cross-env':'10.1.0'};fs.writeFileSync('package.json',JSON.stringify(j,null,2))"`,
  });
  const why = JSON.stringify({ before, after });
  expect(after.seen.tree, why).toBe(before.seen.tree);
  // As Node: the program that asks for it fails to find it.
  expect(after.seen, why).toMatchObject({ crossEnv: 'MODULE_NOT_FOUND', edit: true, mine: true });
  expect(after.health, why).toBe('healthy');
});

for (const [state, call] of Object.entries({
  'no node_modules': 'rm -rf node_modules',
  'an empty node_modules': 'rm -rf node_modules && mkdir node_modules',
})) {
  test(`an open installs where there is ${state}`, async ({ page }) => {
    test.setTimeout(240_000);
    const { after } = await reopened(page, name(), { tree: 'open', call });
    const why = JSON.stringify(after);
    expect(after.seen, why).toMatchObject({ record: 'trusted', picocolors: 'loads', mine: false });
    expect(after.health, why).toBe('healthy');
  });
}

test('a new project whose definition puts a file in node_modules is installed, again after node_modules held that file alone', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const id = name();
  const open = (call: string) =>
    page.evaluate(
      async ({ id, call, LOOK, lock }) => {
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
        const own = '/node_modules/@acme/types/index.d.ts';
        const session = await workbench.openProject(
          projects.vite({
            id,
            viteVersion: '7.3.6',
            files: { '/index.html': '<h1>opened</h1>', [own]: 'export {};\n', ...lock },
          }),
        );
        const typed = async (line: string) => {
          const terminal = session.terminals.open();
          let text = '';
          terminal.attach((chunk) => {
            text += chunk;
          });
          await terminal.run(line).exited;
          await terminal.close();
          return text.trim().split('\n').at(-1) ?? '';
        };
        const { disposition } = workbench.health.snapshot();
        const seen = JSON.parse(await typed(LOOK));
        const acme = await typed('cat node_modules/@acme/types/index.d.ts');
        await typed(call);
        const left = `${JSON.parse(await typed(LOOK)).picocolors}, ${await typed('cat node_modules/@acme/types/index.d.ts')}`;
        await session.close();
        await workbench.close();
        return { disposition, picocolors: seen.picocolors, record: seen.record, acme, left };
      },
      { id, call, LOOK, lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev') },
    );
  const installed = {
    disposition: 'healthy',
    picocolors: 'loads',
    record: 'trusted',
    acme: 'export {};',
  };
  await gotoHarness(page);
  // As an install of the open that failed leaves it: the definition's file, no package.
  const alone =
    'mv node_modules/@acme /tmp/acme && rm -rf node_modules && mkdir node_modules && mv /tmp/acme node_modules/@acme';
  expect(await open(alone)).toEqual({ ...installed, left: 'MODULE_NOT_FOUND, export {};' });
  await gotoHarness(page);
  expect(await open('true')).toEqual({ ...installed, left: 'loads, export {};' });
});

/** The project `id` opened in this page, and a line typed in a terminal of it. */
function terminals(page: import('@playwright/test').Page, id: string) {
  const open = () =>
    page.evaluate(
      async ({ id, lock }) => {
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
            files: { '/index.html': '<h1>opened</h1>', ...lock },
          }),
        );
        const typed = async (line: string, until = '') => {
          const terminal = session.terminals.open();
          let text = '';
          const said = new Promise<void>((resolve) => {
            terminal.attach((chunk) => {
              text += chunk;
              if (text.includes(until)) resolve();
            });
          });
          const { code } = await terminal.run(line).exited;
          // What storage kept is known after the command has ended.
          if (until) await said;
          await terminal.close();
          return { code, text: text.replaceAll('\r', '').trim() };
        };
        const end = async () => {
          await session.close();
          await workbench.close();
        };
        Object.assign(globalThis, { typed, end });
        return workbench.health.snapshot().disposition;
      },
      { id, lock: registryLockFile('/package-lock.json', 'bu-vite-7.3.6-dev') },
    );
  const typed = (line: string, until?: string) =>
    page.evaluate(
      ([line, until]) =>
        (
          globalThis as unknown as {
            typed(line: string, until?: string): Promise<{ code: number; text: string }>;
          }
        ).typed(line!, until),
      [line, until] as const,
    );
  /** What the lines wrote is in storage after it. */
  const end = () => page.evaluate(() => (globalThis as unknown as { end(): Promise<void> }).end());
  return { open, typed, end };
}

test('npm install whose packages storage refused says to run it again; the next open installs nothing', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const storage = await page.context().newCDPSession(page);
  const id = name();
  const { open, typed } = terminals(page, id);
  const seen = async () => JSON.parse((await typed(LOOK)).text.split('\n').at(-1) ?? '') as Seen;

  await gotoHarness(page);
  expect(await open()).toBe('healthy');
  await typed('rm -rf node_modules/picocolors');
  const { origin } = new URL(page.url());
  const { usage } = await storage.send('Storage.getUsageAndQuota', { origin });
  // Room for the install's claim, none for the packages.
  await storage.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: usage + 3_000_000 });
  const install = await typed('npm install', 'install stamp (');
  expect(install.code, install.text).toBe(0);
  expect((await seen()).picocolors).toBe('loads');

  await page.goto('about:blank');
  await storage.send('Storage.overrideQuotaForOrigin', { origin });
  await gotoHarness(page);
  expect(await open()).toBe('healthy');
  expect((await seen()).picocolors).toBe('MODULE_NOT_FOUND');
  expect(install.text).toMatch(/NOT durable; skipping the install stamp \(run npm install again\)/);
});

test('a tree without rollup’s WebAssembly build, as npm’s of Linux x64, no registryOrigin: the open leaves it, the build names npm install, which repairs it', async ({
  page,
}) => {
  test.setTimeout(240_000);
  const { open, typed, end } = terminals(page, name());
  const REFUSED =
    /NotImplementedError: Not implemented: twin-catalogue\.rollup@4\.\d+\.\d+\.delivery \(@rollup\/wasm-node@4\.\d+\.\d+: Error: no connected HTTP registry: set registryOrigin, or run rifty's npm install\)/;
  await gotoHarness(page);
  await open();
  // The lane's registry has no native packages: rifty's tree made npm's in what the build meets, the published
  // `rollup/dist/native.js` and no WebAssembly build beside it.
  const lock = JSON.parse(Object.values(LOCK())[0]!);
  const { version } = lock.packages['node_modules/rollup'];
  const tarball = await page.request.get(`/npm-registry/rollup/-/rollup-${version}.tgz`);
  const published = execFileSync('tar', ['-xzO', 'package/dist/native.js'], {
    input: await tarball.body(),
  });
  const made = await typed(
    `node -e "fs.writeFileSync('node_modules/rollup/dist/native.js', Buffer.from('${published.toString('base64')}', 'base64'))" && rm -rf node_modules/@rollup node_modules/esbuild-wasm && rm node_modules/.rifty-install-stamp.json`,
  );
  expect(made.code, made.text).toBe(0);
  await end();
  await gotoHarness(page);
  expect(await open()).toBe('healthy');
  const refused = await typed('npx vite build');
  expect(refused.code).toBe(1);
  expect(refused.text).toMatch(REFUSED);
  expect((await typed('npm install')).code).toBe(0);
  const built = await typed('npx vite build');
  expect(built.code, built.text).toBe(0);
});
