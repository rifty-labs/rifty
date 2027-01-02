// Probe, not a lane test: the alias `sass` → `npm:sass-embedded@…` in each place (overrides, dependencies, under the
// fallback packages; `sass-embedded` beside or not), npm 11.21.3 (vendored tarball, Node 24.16.0) against rifty's own
// `npm` shell command, COI and no-COI, one loopback registry; rifty's commands over npm's lock and over its own. F0–F11: the rules of sass-override-twin-probe.mts, controls.
// Derived from sass-override-twin-probe.mts (same registry, same generated tarballs: no package code runs; what
// `require('sass')` finds is read from node_modules/sass/package.json).
// Run from the repo root, TMPDIR set (docs/process/rules/temp-files.md):
//   node_modules/.bin/tsx docs/backlog/npm-client/reference/sass-alias-probe.mts
// Outputs of 2027-01-01 (main ef7d00636f): sass-alias-probe.out; with sass-alias-prototype-a.diff applied:
// sass-alias-probe-a.out; -b.diff: sass-alias-probe-b.out; sass-override-twin-prototype.diff: sass-alias-probe-d16.out;
// both: sass-alias-probe-d16-a.out. sass-alias-table.mjs prints sass-alias-table.md from them.
import { execFile, execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const C = fileURLToPath(new URL('../../../../', import.meta.url));
const T = process.env.TMPDIR;
if (!T || !existsSync(T)) throw new Error('set TMPDIR to an existing directory');
if (process.version !== 'v24.16.0')
  throw new Error(`Node 24.16.0 expected, got ${process.version}`);
const { RegistryClient } = await import(`${C}packages/npm-client/src/registry.ts`);
const { makePackageTarball } = await import(
  `${C}packages/npm-client/src/_test-fixtures/tar-builder.ts`
);
const { Shell } = await import(`${C}packages/shell/src/index.ts`);
const { createMemoryFs } = await import(`${C}packages/vfs/src/internal/index.ts`);
const { createNpmShellCommand } = await import(
  `${C}packages/workbench/src/glue/npm-shell-command.ts`
);
const { createTestNpmPackageAcquisitionAuthority } = await import(
  `${C}packages/workbench/src/glue/npm-shell-command.test-fixture.ts`
);
const sassMeta = JSON.parse(
  readFileSync(`${C}tools/shadow-registry/src/fixtures/sass-1.100.0-registry.json`, 'utf8'),
);
const wild = JSON.parse(
  readFileSync(
    `${C}docs/backlog/npm-client/reference/sass-alias-override-wild-subtrees.json`,
    'utf8',
  ),
);

type Fields = Record<string, unknown>;
type Registry = Record<string, Record<string, Fields>>;
const SASS = {
  dependencies: sassMeta.dependencies,
  optionalDependencies: sassMeta.optionalDependencies,
};
const COMMON: Registry = {
  chokidar: { '5.0.0': {} },
  immutable: { '5.1.5': {} },
  'source-map-js': { '1.2.1': {} },
  '@parcel/watcher': { '2.4.1': {} },
};
const SYNTHETIC: Registry = {
  ...COMMON,
  'sass-embedded': {
    '1.100.0': {
      dependencies: { immutable: '^5.1.5' },
      optionalDependencies: {
        'sass-embedded-all-unknown': '1.100.0',
        'sass-embedded-linux-x64': '1.100.0',
        'sass-embedded-unknown-all': '1.100.0',
      },
    },
  },
  'sass-embedded-all-unknown': {
    '1.100.0': { cpu: ['!arm', '!arm64', '!riscv64', '!x64'], dependencies: { sass: '1.100.0' } },
  },
  'sass-embedded-unknown-all': {
    '1.100.0': {
      os: ['!android', '!darwin', '!linux', '!win32'],
      dependencies: { sass: '1.100.0' },
    },
  },
  'sass-embedded-linux-x64': { '1.100.0': { os: ['linux'], cpu: ['x64'] } },
  sass: { '1.100.0': SASS, '1.99.0': SASS, '1.90.0': SASS },
  'other-parent': { '1.0.0': { dependencies: { sass: '^1.90.0' } } },
  'asks-sass-embedded': { '1.0.0': { dependencies: { 'sass-embedded': '1.100.0' } } },
};
/** A project's subtree as its lock has it, with `sass` itself (the twin) at the same version. */
const wildRegistry = (packages: Registry, version: string): Registry => ({
  ...COMMON,
  ...packages,
  sass: { [version]: SASS },
});

const SE = { 'sass-embedded': '1.100.0' };
const P = '1.99.0';
const ALIAS = 'npm:sass-embedded@1.100.0';
interface Form {
  id: string;
  title: string;
  manifest: Fields;
  registry: Registry;
}
const synthetic = (id: string, title: string, manifest: Fields): Form => ({
  id,
  title,
  manifest,
  registry: SYNTHETIC,
});
const FORMS: Form[] = [
  synthetic('F0', 'control: no overrides', { dependencies: SE }),
  // Rules for `sass` without the alias (sass-override-twin-probe.mts): ok on main stays ok.
  synthetic('F0b', 'no overrides, sass 1.99.0 in deps', { dependencies: { ...SE, sass: P } }),
  synthetic('F1', 'nested pin', { dependencies: SE, overrides: { 'sass-embedded': { sass: P } } }),
  synthetic('F2', 'top-level pin', { dependencies: SE, overrides: { sass: P } }),
  synthetic('F3', 'pin under another parent', {
    dependencies: { ...SE, 'other-parent': '1.0.0' },
    overrides: { 'other-parent': { sass: P } },
  }),
  synthetic('F4', 'nested pin + sass 1.99.0 in deps', {
    dependencies: { ...SE, sass: P },
    overrides: { 'sass-embedded': { sass: P } },
  }),
  synthetic('F5', 'nested pin + sass ^1.90.0 in deps', {
    dependencies: { ...SE, sass: '^1.90.0' },
    overrides: { 'sass-embedded': { sass: P } },
  }),
  synthetic('F6', '$sass + sass 1.99.0 in deps', {
    dependencies: { ...SE, sass: P },
    overrides: { sass: '$sass' },
  }),
  synthetic('F7', 'nested $sass + sass 1.99.0 in deps', {
    dependencies: { ...SE, sass: P },
    overrides: { 'sass-embedded': { sass: '$sass' } },
  }),
  synthetic('F8', 'intermediate key', {
    dependencies: SE,
    overrides: {
      'sass-embedded': {
        'sass-embedded-all-unknown': { sass: P },
        'sass-embedded-unknown-all': { sass: P },
      },
    },
  }),
  synthetic('F8b', 'top-level pin + intermediate key', {
    dependencies: SE,
    overrides: {
      sass: P,
      'sass-embedded': {
        'sass-embedded-all-unknown': { sass: P },
        'sass-embedded-unknown-all': { sass: P },
      },
    },
  }),
  synthetic('F9', 'nested pin, sass-embedded through a dependency', {
    dependencies: { 'asks-sass-embedded': '1.0.0' },
    overrides: { 'sass-embedded': { sass: P } },
  }),
  synthetic('F10', 'nested pin under sass-embedded@1.100.0', {
    dependencies: SE,
    overrides: { 'sass-embedded@1.100.0': { sass: P } },
  }),
  synthetic('F11', 'nested pin + another sass consumer', {
    dependencies: { ...SE, 'other-parent': '1.0.0' },
    overrides: { 'sass-embedded': { sass: P } },
  }),
  synthetic('F12', 'alias in overrides, sass-embedded beside (devDependencies)', {
    devDependencies: SE,
    overrides: { sass: ALIAS },
  }),
  synthetic('F12b', 'alias in overrides, sass-embedded beside (dependencies)', {
    dependencies: SE,
    overrides: { sass: ALIAS },
  }),
  synthetic('F12c', 'alias under the fallback keys, sass-embedded beside', {
    devDependencies: SE,
    overrides: {
      'sass-embedded': {
        'sass-embedded-all-unknown': { sass: ALIAS },
        'sass-embedded-unknown-all': { sass: ALIAS },
      },
    },
  }),
  synthetic('F12d', 'alias in dependencies, sass-embedded beside', {
    dependencies: { ...SE, sass: ALIAS },
  }),
  synthetic('F12e', 'alias in dependencies alone', { dependencies: { sass: ALIAS } }),
  synthetic('F12f', 'alias in overrides alone, a dependency asks for sass', {
    dependencies: { 'other-parent': '1.0.0' },
    overrides: { sass: ALIAS },
  }),
  synthetic('F12g', 'alias in dependencies alone, a dependency asks for sass-embedded', {
    dependencies: { sass: ALIAS, 'asks-sass-embedded': '1.0.0' },
  }),
  ...wild.projects.map(
    (project: { id: string; source: string; version: string; packages: Registry }): Form => ({
      id: project.id,
      title: `${project.source}: alias, devDependencies, sass-embedded ${project.version}`,
      manifest: {
        devDependencies: { 'sass-embedded': project.version },
        overrides: { sass: `npm:sass-embedded@${project.version}` },
      },
      registry: wildRegistry(project.packages, project.version),
    }),
  ),
];

// One npm, one registry; the registry serves the form being run.
const dir = mkdtempSync(join(T, 'sass-alias-probe-'));
execFileSync('tar', [
  'xzf',
  `${C}tools/node-parity-runner/fixtures/npm/vendor/npm-11.21.3.tgz`,
  '-C',
  dir,
]);
let registry: Registry = SYNTHETIC;
let origin = '';
const server = createServer(async (request, response) => {
  const path = decodeURIComponent(request.url ?? '/').slice(1);
  const [, of, version] = /^(.+)\/-\/(.+)\.tgz$/.exec(path) ?? [];
  if (of && version) return response.end(await makePackageTarball(of, version));
  const versions = registry[path];
  if (!versions) return response.writeHead(404).end();
  const list = Object.keys(versions);
  response.end(
    JSON.stringify({
      name: path,
      'dist-tags': { latest: list[0] },
      versions: Object.fromEntries(
        list.map((v) => [
          v,
          {
            name: path,
            version: v,
            ...versions[v],
            dist: { tarball: `${origin}/${path}/-/${v}.tgz` },
          },
        ]),
      ),
    }),
  );
});
await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const env = {
  HOME: dir,
  TMPDIR: dir,
  npm_config_globalconfig: join(dir, 'global.npmrc'),
  npm_config_registry: `${origin}/`,
};
const node = (args: string[], cwd: string) =>
  new Promise<{ code: number; stdout: string; stderr: string }>((resolve) =>
    execFile(
      process.execPath,
      args,
      { cwd, env, timeout: 60_000, encoding: 'utf8' },
      (error, stdout, stderr) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    ),
  );
const npm = async (args: string[], cwd: string) => {
  const run = await node(
    [join(dir, 'package/bin/npm-cli.js'), ...args, '--no-audit', '--no-fund', '--ignore-scripts'],
    cwd,
  );
  const lines = run.stderr.split('\n');
  const why =
    lines.find((line) => /Missing|Invalid/.test(line)) ??
    lines.find((line) => /npm error code/.test(line));
  return run.code === 0
    ? 'ok'
    : `exit ${run.code}${why ? ` (${why.replace(/^npm error /, '').trim()})` : ''}`;
};
const hostRequire = async (cwd: string) => {
  const code = `try{const p=require.resolve('sass/package.json',{paths:[process.cwd()]});const m=require(p);console.log(m.name+'@'+m.version)}catch(e){console.log(e.code)}`;
  return (await node(['-e', code], cwd)).stdout.trim();
};
const sassEntries = (lock: string) =>
  Object.entries(JSON.parse(lock).packages as Record<string, { version?: string; name?: string }>)
    .filter(([path]) => /(^|\/)sass$/.test(path))
    .map(
      ([path, { version, name }]) =>
        `${path.replace(/node_modules\//g, '')}=${name ? `${name}@` : ''}${version}`,
    );
/** What became of npm's lock: kept, kept with rifty's twin entry added, or entries of `sass` dropped. */
function fate(npmLock: string, after: string | undefined): string {
  if (after === undefined || after === npmLock) return 'unchanged';
  const now = new Set(sassEntries(after));
  const dropped = sassEntries(npmLock).filter((entry) => !now.has(entry));
  return dropped.length > 0
    ? `rewritten, npm's entries dropped: ${dropped.join(' ')} → ${sassOf(after)}`
    : `rewritten, npm's sass entries kept (${sassOf(after)})`;
}
const sassOf = (lock: string | undefined) =>
  lock === undefined
    ? '-'
    : Object.entries(
        JSON.parse(lock).packages as Record<string, { version?: string; name?: string }>,
      )
        .filter(([path]) => /(^|\/)sass$/.test(path))
        .map(
          ([path, { version, name }]) =>
            `${path.replace(/node_modules\//g, '')}=${name ? `${name}@` : ''}${version}`,
        )
        .join(' ') || '(none)';

/** Lock entries unlike npm's: added, missing, or the fields that differ. */
function unlike(npmLock: string, lock: string): string {
  const entries = (text: string) => JSON.parse(text).packages as Record<string, Fields>;
  const [npms, own] = [entries(npmLock), entries(lock)];
  const out: string[] = [];
  for (const path of new Set([...Object.keys(npms), ...Object.keys(own)])) {
    const [a, b] = [npms[path], own[path]];
    const fields = [...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].filter(
      (key) =>
        key !== 'integrity' &&
        key !== 'resolved' &&
        JSON.stringify(a?.[key]) !== JSON.stringify(b?.[key]),
    );
    const at = path.replace(/node_modules\//g, '');
    if (!a) out.push(`+${at}`);
    else if (!b) out.push(`-${at}`);
    else if (fields.length > 0) out.push(`${at} (${fields.join(', ')})`);
  }
  return out.join('; ') || 'nothing';
}
const visible = (names: string[]) =>
  names
    .filter((name) => !name.startsWith('.'))
    .sort()
    .join(' ') || '(none)';

type Tier = 'coi' | 'no-coi';
async function rifty(manifest: string, tier: Tier, lock: string | undefined, command: string) {
  const pair = createMemoryFs();
  await pair.vfs.mkdir('/app', { recursive: true });
  await pair.vfs.writeFile('/app/package.json', manifest);
  if (lock) await pair.vfs.writeFile('/app/package-lock.json', lock);
  const base = {
    vfs: pair.vfs,
    registry: new RegistryClient({ baseUrl: origin, maxRetries: 0 }),
    runtimeTier: tier,
  };
  const packages = createTestNpmPackageAcquisitionAuthority(base);
  const shell = new Shell({ cwd: '/app', fileSystem: pair.fsSync });
  shell.registerCommand(
    'npm',
    createNpmShellCommand({ ...base, packageAcquisitionAuthority: packages }),
  );
  try {
    const run = await shell.run(command);
    const after: string | undefined = await pair.vfs
      .readFileText('/app/package-lock.json')
      .catch(() => undefined);
    const found: string | undefined = await pair.vfs
      .readFileText('/app/node_modules/sass/package.json')
      .catch(() => undefined);
    const required = found
      ? `${JSON.parse(found).name}@${JSON.parse(found).version}`
      : 'MODULE_NOT_FOUND';
    return {
      exit: run.exitCode as number,
      stdout: run.stdout as string,
      stderr: run.stderr as string,
      lock: after,
      changed: lock !== undefined && after !== lock,
      required,
      tree: visible(
        (await pair.vfs.readdir('/app/node_modules').catch(() => [])).map(
          (entry: string | { name: string }) => (typeof entry === 'string' ? entry : entry.name),
        ),
      ),
    };
  } finally {
    await packages.quiesce();
  }
}
const outcome = (run: { exit: number; stderr: string }) =>
  run.exit === 0
    ? 'ok'
    : `exit ${run.exit} (${/^npm error code EUSAGE$/m.test(run.stderr) ? 'EUSAGE: ' : ''}${run.stderr
        .trim()
        .split('\n')
        .pop()
        ?.replace(/^npm error /, '')})`;

const outputs: string[] = [];
console.log(
  'npm 11.21.3, Node',
  process.version,
  '— sass entries of the lock; require = what require("sass") finds from the project',
);
try {
  for (const form of FORMS) {
    registry = form.registry;
    const manifest = `${JSON.stringify({ name: 'app', version: '1.0.0', ...form.manifest }, null, 2)}\n`;
    const npmDir = join(dir, `${form.id}-npm`);
    mkdirSync(npmDir);
    writeFileSync(join(npmDir, 'package.json'), manifest);
    const lockOnly = await npm(['install', '--package-lock-only'], npmDir);
    const npmLock = readFileSync(join(npmDir, 'package-lock.json'), 'utf8');
    const ownCi = await npm(['ci'], npmDir);
    console.log(`\n${form.id} ${form.title}: ${JSON.stringify(form.manifest)}`);
    console.log(
      `  npm: install ${lockOnly}, lock ${sassOf(npmLock)}; npm ci ${ownCi}; require ${await hostRequire(npmDir)}`,
    );
    for (const tier of ['coi', 'no-coi'] as const) {
      const fresh = await rifty(manifest, tier, undefined, 'npm install');
      let hostCi = '-';
      if (fresh.lock) {
        const hostDir = join(dir, `${form.id}-host-${tier}`);
        mkdirSync(hostDir);
        writeFileSync(join(hostDir, 'package.json'), manifest);
        writeFileSync(join(hostDir, 'package-lock.json'), fresh.lock);
        hostCi = await npm(['ci'], hostDir);
      }
      if (fresh.lock && tier === 'coi')
        console.log(
          `  differs: lock entries ${unlike(npmLock, fresh.lock)}; node_modules npm: ${visible(readdirSync(join(npmDir, 'node_modules')))}, rifty: ${fresh.tree}`,
        );
      const again = fresh.lock ? await rifty(manifest, tier, fresh.lock, 'npm install') : undefined;
      const ownCiRifty = fresh.lock ? await rifty(manifest, tier, fresh.lock, 'npm ci') : undefined;
      console.log(
        `  rifty ${tier}: over its own lock: npm install ${again ? `${outcome(again)}, lock ${again.lock === fresh.lock ? 'unchanged' : 'rewritten'}` : '-'}; npm ci ${ownCiRifty ? outcome(ownCiRifty) : '-'}`,
      );
      const over = await rifty(manifest, tier, npmLock, 'npm install');
      const ci = await rifty(manifest, tier, npmLock, 'npm ci');
      console.log(
        `  rifty ${tier}: npm install ${outcome(fresh)}, lock ${sassOf(fresh.lock)}, require ${fresh.required}; host npm ci on that lock ${hostCi}`,
      );
      console.log(
        `  rifty ${tier}: over npm's lock: npm install ${outcome(over)}, lock ${fate(npmLock, over.lock)}, require ${over.required}; npm ci ${outcome(ci)}`,
      );
      if (fate(npmLock, over.lock).includes('dropped') || over.exit !== 0)
        outputs.push(
          `${form.id} ${tier}, npm install over npm's lock, exit ${over.exit}\n--- stdout\n${over.stdout}--- stderr\n${over.stderr}`,
        );
    }
  }
  console.log(
    "\nOutput of rifty's `npm install` over npm's lock where it dropped npm's entries or failed (stdout and stderr in full):",
  );
  for (const text of outputs) console.log(`\n${text}`);
} finally {
  server.close();
  if (dir.startsWith(`${T}/sass-alias-probe-`)) rmSync(dir, { recursive: true, force: true });
}
