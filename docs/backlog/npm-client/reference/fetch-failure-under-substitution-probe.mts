// Probe, not a lane test: one set of manifests installed by rifty's `install()` (MemoryVfs) and by the
// npm on PATH against one loopback registry that fails the listed tarballs: drops the connection
// (every form in full), then 404, 500 and bytes of another archive (exit codes). NO_NPM=1: rifty alone.
// Run from the repo root, TMPDIR set (docs/process/rules/temp-files.md):
//   node_modules/.bin/tsx docs/backlog/npm-client/reference/fetch-failure-under-substitution-probe.mts
// Output of 2027-01-01: fetch-failure-under-substitution-probe.out
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const C = fileURLToPath(new URL('../../../../', import.meta.url));
const T = process.env.TMPDIR;
if (!T || !existsSync(T)) throw new Error('set TMPDIR to an existing directory');
const F = `${C}packages/npm-client/src`;
const { MemoryVfs } = await import(`${C}packages/vfs/src/index.ts`);
const fx = await import(`${F}/_test-fixtures/sass-embedded-substitution.ts`);
const { install } = await import(`${F}/installer.ts`);
const { computeIntegrity } = await import(`${F}/tarball-cache.ts`);
const { RegistryClient } = await import(`${F}/registry.ts`);
const { LedgerTarballCache, auxiliaryRegistryEntry: aux } = fx;

const ROOT = '/app';
const WASM = 'lightningcss-wasm';
const x64 = { os: ['linux'], cpu: ['x64'] };
const wasm = readFileSync(`${C}tools/shadow-registry/src/fixtures/${WASM}-1.32.0.tgz`);
const esbuildWasm = readFileSync(
  `${C}tests/integration/fixtures/registry/rollup-companions/packages/esbuild-wasm-0.28.0.tgz`,
);
const published = [
  ...(await fx.loadOfficialSassEntries()),
  ...(await Promise.all([
    aux(
      '@parcel/watcher',
      '2.5.6',
      { 'detect-libc': '^2.0.3' },
      {
        scripts: { install: 'node scripts/build-from-source.js' },
        optionalDependencies: { '@parcel/watcher-linux-x64-glibc': '2.5.6' },
      },
    ),
    aux('@parcel/watcher-linux-x64-glibc', '2.5.6', {}, x64),
    aux('detect-libc', '2.1.2'),
    aux('lightningcss', '1.32.0', { 'detect-libc': '^2.0.3' }),
    aux('plain', '1.0.0'),
    aux('zwatch', '1.0.0', { 'detect-libc': '^2.0.3' }),
    aux('needy', '1.0.0', { 'detect-libc': '^2.0.3' }),
    // Its manifest cut: no native packages, not all it needs; `sass` and what it needs are npm's archives.
    aux('sass-embedded', '1.100.0', {
      '@bufbuild/protobuf': '^2.5.0',
      immutable: '^5.1.5',
      rxjs: '^7.4.0',
    }),
    aux('@bufbuild/protobuf', '2.12.0'),
    aux('rxjs', '7.8.2', { tslib: '^2.1.0' }),
    aux('tslib', '2.8.1'),
    aux('needs-rxjs', '1.0.0', { rxjs: '^7.4.0' }),
    aux('esbuild', '0.28.0'),
    aux('needs-tslib', '1.0.0', { tslib: '^2.1.0' }),
    aux('zneeds-tslib', '1.0.0', { tslib: '^2.1.0' }),
    aux('wrap', '1.0.0', { 'zneeds-tslib': '1.0.0' }),
  ])),
  {
    manifest: {
      name: WASM,
      version: '1.32.0',
      dependencies: { 'napi-wasm': '^1.0.1' },
      bundleDependencies: ['napi-wasm'],
      dist: {
        tarball: `https://fixture.invalid/${WASM}-1.32.0.tgz`,
        integrity: await computeIntegrity(wasm),
      },
    },
    tarball: wasm,
  },
  {
    manifest: {
      name: 'esbuild-wasm',
      version: '0.28.0',
      dist: {
        tarball: 'https://fixture.invalid/esbuild-wasm-0.28.0.tgz',
        integrity: await computeIntegrity(esbuildWasm),
      },
    },
    tarball: esbuildWasm,
  },
];
const failsOn = (failing: readonly string[], url: string) =>
  failing.find((name) => new RegExp(`/${encodeURIComponent(name)}-\\d`).test(url));
const NAMES = [
  'lightningcss',
  WASM,
  'detect-libc',
  '@parcel/watcher',
  '@parcel/watcher-linux-x64-glibc',
  'plain',
  'zwatch',
  'needy',
  'sass-embedded',
  'sass',
  'rxjs',
  'tslib',
  'needs-rxjs',
  'esbuild',
  'esbuild-wasm',
  'needs-tslib',
  'zneeds-tslib',
  'wrap',
];
const lockNames = (lock: { packages?: Record<string, unknown> }) =>
  Object.keys(lock.packages ?? {})
    .filter((k) => k !== '')
    .map((k) => k.replace(/^node_modules\//, ''))
    .join(', ') || '-';
interface Outcome {
  exit: string;
  nm: string;
  lock: string;
  text: string;
  lockText?: string;
}

async function rifty(
  deps: object,
  optional: object,
  failing: readonly string[],
  retry: boolean,
  lockText?: string,
): Promise<Outcome[]> {
  const vfs = new MemoryVfs();
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.writeFile(
    `${ROOT}/package.json`,
    JSON.stringify({ name: 'app', dependencies: deps, optionalDependencies: optional }),
  );
  if (lockText) await vfs.writeFile(`${ROOT}/package-lock.json`, lockText);
  const tarballCache = new LedgerTarballCache();
  const once = async (fails: readonly string[]): Promise<Outcome> => {
    failingNow = fails;
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(' '));
    let exit = '0';
    let text = '';
    try {
      await install({
        vfs,
        cwd: ROOT,
        registry: new RegistryClient({
          baseUrl: `http://127.0.0.1:${port}`,
          sleep: async () => {},
        }),
        tarballCache,
        onSubstitution: () => {},
        ignoreScripts: true,
      } as never);
    } catch (e) {
      exit = 'throw';
      text = String((e as Error)?.message ?? e)
        .split('\n')[0]!
        .replaceAll(String(port), 'PORT')
        .slice(0, 160);
    }
    console.warn = warn;
    const there = [];
    for (const n of NAMES) if (await vfs.exists(`${ROOT}/node_modules/${n}`)) there.push(n);
    const lockPath = `${ROOT}/package-lock.json`;
    const lock = (await vfs.exists(lockPath))
      ? lockNames(JSON.parse(new TextDecoder().decode(await vfs.readFile(lockPath))))
      : '-';
    return {
      exit,
      nm: there.join(', ') || '-',
      lock,
      text: text || warned.join(' | ').replaceAll(String(port), 'PORT').slice(0, 260),
    };
  };
  const first = await once(failing);
  return retry ? [first, await once([])] : [first];
}

let failingNow: readonly string[] = [];
let kind: 'reset' | '404' | '500' | 'other bytes' = 'reset';
const byName = new Map(published.map((e) => [e.manifest.name, e] as const));
const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url ?? '');
  const port = (server.address() as AddressInfo).port;
  const tgz = /^\/-\/(.+)-(\d[^/]*)\.tgz$/.exec(url);
  if (tgz) {
    const e = byName.get(tgz[1]!);
    if (!e) return void res.writeHead(404).end();
    if (failsOn(failingNow, `/${encodeURIComponent(tgz[1]!)}-${tgz[2]}`)) {
      if (kind === 'reset') return void req.socket.destroy();
      if (kind === 'other bytes') return void res.writeHead(200).end('other bytes');
      return void res.writeHead(Number(kind)).end();
    }
    return void res
      .writeHead(200, { 'content-type': 'application/octet-stream' })
      .end(Buffer.from(e.tarball));
  }
  const e = byName.get(url.slice(1));
  if (!e) return void res.writeHead(404).end('{}');
  const tarball = `http://127.0.0.1:${port}/-/${e.manifest.name}-${e.manifest.version}.tgz`;
  const m = { ...e.manifest, dist: { ...e.manifest.dist, tarball } };
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      name: m.name,
      'dist-tags': { latest: m.version },
      versions: { [m.version]: m },
    }),
  );
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const port = (server.address() as AddressInfo).port;
const run = promisify(execFile);

async function npm(
  deps: object,
  optional: object,
  failing: readonly string[],
  retry: boolean,
  lockText?: string,
): Promise<Outcome[]> {
  const d = mkdtempSync(join(T!, 'fetch-failure-npm-'));
  const app = join(d, 'app');
  mkdirSync(app);
  writeFileSync(join(d, 'user.npmrc'), '');
  writeFileSync(join(d, 'global.npmrc'), '');
  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({ name: 'app', dependencies: deps, optionalDependencies: optional }),
  );
  if (lockText) writeFileSync(join(app, 'package-lock.json'), lockText);
  const once = async (fails: readonly string[]): Promise<Outcome> => {
    failingNow = fails;
    let exit = '0';
    let out = '';
    try {
      const r = await run(
        'npm',
        [
          'install',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--fetch-retries=0',
          '--loglevel=warn',
          `--registry=http://127.0.0.1:${port}/`,
          `--cache=${join(d, 'cache')}`,
          `--userconfig=${join(d, 'user.npmrc')}`,
        ],
        { cwd: app, env: { ...process.env, npm_config_globalconfig: join(d, 'global.npmrc') } },
      );
      out = r.stdout + r.stderr;
    } catch (e) {
      const x = e as { code: number; stdout: string; stderr: string };
      exit = String(x.code);
      out = x.stdout + x.stderr;
    }
    const there = NAMES.filter((n) => existsSync(join(app, 'node_modules', n)));
    const lockPath = join(app, 'package-lock.json');
    const lock = existsSync(lockPath) ? lockNames(JSON.parse(readFileSync(lockPath, 'utf8'))) : '-';
    const text = out
      .split('\n')
      .filter((l) => /npm (error|warn) (code|network request)/.test(l))
      .join(' | ')
      .replaceAll(String(port), 'PORT');
    const lockText = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : undefined;
    return { exit, nm: there.join(', ') || '-', lock, text, ...(lockText && { lockText }) };
  };
  const first = await once(failing);
  return retry ? [first, await once([])] : [first];
}

const lc = { lightningcss: '1.32.0' };
const watcher = { '@parcel/watcher': '2.5.6' };
const W = '@parcel/watcher';
const sass = { 'sass-embedded': '1.100.0' };
const FORMS: [string, object, object, string[], boolean?][] = [
  [
    'A lightningcss + opt watcher; watcher+detect-libc fail [D04]',
    lc,
    watcher,
    [W, 'detect-libc'],
    true,
  ],
  ['B lightningcss + opt watcher; watcher fails', lc, watcher, [W]],
  ['C lightningcss + opt watcher; detect-libc fails', lc, watcher, ['detect-libc']],
  [
    'D lightningcss + required watcher; watcher+detect-libc fail',
    { ...lc, ...watcher },
    {},
    [W, 'detect-libc'],
  ],
  [
    'E lightningcss + required watcher; detect-libc fails',
    { ...lc, ...watcher },
    {},
    ['detect-libc'],
  ],
  ['F lightningcss alone; detect-libc fails', lc, {}, ['detect-libc']],
  [
    'G plain + opt watcher; watcher+detect-libc fail',
    { plain: '1.0.0' },
    watcher,
    [W, 'detect-libc'],
  ],
  ['H plain + opt watcher; detect-libc fails', { plain: '1.0.0' }, watcher, ['detect-libc']],
  ['I plain + opt watcher; watcher fails', { plain: '1.0.0' }, watcher, [W]],
  ['J lightningcss + opt watcher; nothing fails', lc, watcher, []],
  ['K lightningcss alone; nothing fails', lc, {}, []],
  [
    'L lightningcss + opt zwatch (placed after detect-libc); zwatch+detect-libc fail',
    lc,
    { zwatch: '1.0.0' },
    ['zwatch', 'detect-libc'],
  ],
  [
    'M plain + required watcher; detect-libc fails',
    { plain: '1.0.0', ...watcher },
    {},
    ['detect-libc'],
  ],
  ['N lightningcss + opt watcher; watcher+lightningcss-wasm fail', lc, watcher, [W, WASM], true],
  ['O lightningcss alone; lightningcss-wasm fails', lc, {}, [WASM]],
  ['P lightningcss alone; lightningcss fails', lc, {}, ['lightningcss']],
  ['Q lightningcss + opt watcher; watcher+lightningcss fail', lc, watcher, [W, 'lightningcss']],
  [
    'R lightningcss + opt watcher, zwatch; both and detect-libc fail',
    lc,
    { ...watcher, zwatch: '1.0.0' },
    [W, 'zwatch', 'detect-libc'],
  ],
  [
    'S lightningcss + opt watcher, zwatch; watcher+detect-libc fail',
    lc,
    { ...watcher, zwatch: '1.0.0' },
    [W, 'detect-libc'],
  ],
  [
    'T lightningcss + required needy + opt watcher; watcher+detect-libc fail',
    { ...lc, needy: '1.0.0' },
    watcher,
    [W, 'detect-libc'],
  ],
  ['U plain + opt lightningcss; lightningcss-wasm fails', { plain: '1.0.0' }, lc, [WASM]],
  [
    'V plain + opt lightningcss, zwatch; zwatch+detect-libc fail',
    { plain: '1.0.0' },
    { ...lc, zwatch: '1.0.0' },
    ['zwatch', 'detect-libc'],
  ],
  [
    'W plain + opt lightningcss, zwatch; detect-libc fails',
    { plain: '1.0.0' },
    { ...lc, zwatch: '1.0.0' },
    ['detect-libc'],
  ],
  ['X sass-embedded; sass fails', sass, {}, ['sass']],
  ['Y sass-embedded; chokidar (needed by sass) fails', sass, {}, ['chokidar']],
  [
    'Z sass-embedded + opt needs-rxjs; needs-rxjs+rxjs fail',
    sass,
    { 'needs-rxjs': '1.0.0' },
    ['needs-rxjs', 'rxjs'],
  ],
  ['AA sass-embedded; immutable (needed by it and by sass) fails', sass, {}, ['immutable']],
  ['AB esbuild; esbuild-wasm fails', { esbuild: '0.28.0' }, {}, ['esbuild-wasm']],
  [
    'AC sass-embedded + opt needs-rxjs; needs-rxjs+tslib (needed by rxjs) fail',
    sass,
    { 'needs-rxjs': '1.0.0' },
    ['needs-rxjs', 'tslib'],
  ],
  [
    'AD sass-embedded + opt needs-tslib; needs-tslib+tslib (needed by rxjs) fail',
    sass,
    { 'needs-tslib': '1.0.0' },
    ['needs-tslib', 'tslib'],
  ],
  [
    'AE sass-embedded + opt wrap (needs zneeds-tslib); zneeds-tslib+tslib fail',
    sass,
    { wrap: '1.0.0' },
    ['zneeds-tslib', 'tslib'],
  ],
];
console.log(
  `node ${process.version}, npm ${execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim()}`,
);
const show = (who: string, [first, again]: Outcome[]) => {
  const line = (o: Outcome) =>
    `exit ${o.exit} | node_modules: ${o.nm} | lock: ${o.lock}${o.text ? `\n          ${o.text}` : ''}`;
  console.log(`  ${who}: ${line(first!)}`);
  if (again) console.log(`  ${who} again, registry whole: ${line(again)}`);
};
const npmToo = !process.env.NO_NPM;
for (const [label, deps, optional, failing, retry = false] of FORMS) {
  console.log(`## ${label}`);
  if (npmToo) show('npm ', await npm(deps, optional, failing, retry));
  show('rifty', await rifty(deps, optional, failing, retry));
}
if (npmToo) {
  console.log('## O over the lock npm wrote for it, nothing cached');
  const [{ lockText }] = (await npm(lc, {}, [], false)) as [Outcome];
  if (!lockText) throw new Error('npm wrote no lock');
  show('npm ', await npm(lc, {}, [WASM], false, lockText));
  show('rifty', await rifty(lc, {}, [WASM], false, lockText));
}
for (kind of ['404', '500', 'other bytes'] as const) {
  console.log(`## ${kind} instead of a dropped connection: exit of npm / rifty`);
  for (const [label, deps, optional, failing] of FORMS) {
    if (failing.length === 0) continue;
    const ours = (await rifty(deps, optional, failing, false))[0]!;
    const npms = npmToo ? (await npm(deps, optional, failing, false))[0]!.exit : '-';
    console.log(
      `  ${label.split(' ')[0]} ${npms} / ${ours.exit}${ours.exit === '0' ? '' : `: ${ours.text}`}`,
    );
  }
}
server.close();
