// Probe, not a lane test: one set of manifests installed by rifty's `install()` (MemoryVfs) and by the
// npm on PATH against a loopback registry that drops the connection on the listed tarballs.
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
const { SassFixtureRegistry, LedgerTarballCache, auxiliaryRegistryEntry: aux } = fx;

const ROOT = '/app';
const WASM = 'lightningcss-wasm';
const x64 = { os: ['linux'], cpu: ['x64'] };
const wasm = readFileSync(`${C}tools/shadow-registry/src/fixtures/${WASM}-1.32.0.tgz`);
const published = [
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
];
const failsOn = (failing: readonly string[], url: string) =>
  failing.find((name) => new RegExp(`/${encodeURIComponent(name)}-\\d`).test(url));
class FailingRegistry extends SassFixtureRegistry {
  constructor(private readonly failing: readonly string[]) {
    super(published);
  }
  override async getTarball(url: string, options = {}) {
    const hit = failsOn(this.failing, url);
    if (hit) throw new Error(`offline ${hit}`);
    return super.getTarball(url, options);
  }
}
const NAMES = [
  'lightningcss',
  WASM,
  'detect-libc',
  '@parcel/watcher',
  '@parcel/watcher-linux-x64-glibc',
  'plain',
  'zwatch',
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
}

async function rifty(
  deps: object,
  optional: object,
  failing: readonly string[],
  retry: boolean,
): Promise<Outcome[]> {
  const vfs = new MemoryVfs();
  await vfs.mkdir(ROOT, { recursive: true });
  await vfs.writeFile(
    `${ROOT}/package.json`,
    JSON.stringify({ name: 'app', dependencies: deps, optionalDependencies: optional }),
  );
  const tarballCache = new LedgerTarballCache();
  const once = async (fails: readonly string[]): Promise<Outcome> => {
    const warned: string[] = [];
    const warn = console.warn;
    console.warn = (...a: unknown[]) => void warned.push(a.map(String).join(' '));
    let exit = '0';
    let text = '';
    try {
      await install({
        vfs,
        cwd: ROOT,
        registry: new FailingRegistry(fails),
        tarballCache,
        onSubstitution: () => {},
        ignoreScripts: true,
      } as never);
    } catch (e) {
      exit = 'throw';
      text = String((e as Error)?.message ?? e)
        .split('\n')[0]!
        .slice(0, 120);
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
      text: text || warned.join(' | ').slice(0, 160),
    };
  };
  const first = await once(failing);
  return retry ? [first, await once([])] : [first];
}

let failingNow: readonly string[] = [];
const byName = new Map(published.map((e) => [e.manifest.name, e] as const));
const server = createServer((req, res) => {
  const url = decodeURIComponent(req.url ?? '');
  const port = (server.address() as AddressInfo).port;
  const tgz = /^\/-\/(.+)-(\d[^/]*)\.tgz$/.exec(url);
  if (tgz) {
    const e = byName.get(tgz[1]!);
    if (!e) return void res.writeHead(404).end();
    if (failsOn(failingNow, `/${encodeURIComponent(tgz[1]!)}-${tgz[2]}`))
      return void req.socket.destroy();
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
    return { exit, nm: there.join(', ') || '-', lock, text };
  };
  const first = await once(failing);
  return retry ? [first, await once([])] : [first];
}

const lc = { lightningcss: '1.32.0' };
const watcher = { '@parcel/watcher': '2.5.6' };
const W = '@parcel/watcher';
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
for (const [label, deps, optional, failing, retry = false] of FORMS) {
  console.log(`## ${label}`);
  show('npm ', await npm(deps, optional, failing, retry));
  show('rifty', await rifty(deps, optional, failing, retry));
}
server.close();
