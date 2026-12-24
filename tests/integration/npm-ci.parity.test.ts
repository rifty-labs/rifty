/**
 * `npm ci`: npm 11.21.3 and rifty's npm start from the same files, over one local registry. Compared:
 * exit code, what npm says of a refusal, package.json and package-lock.json byte for byte, every file
 * below `node_modules` and npm's record of it.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { RegistryClient, computeIntegrity, install } from '@riftydev/npm-client';
import { planShadowSubstitutionsFromLockfile } from '@riftydev/npm-client/installed';
import { type ProcessExit, Shell } from '@riftydev/shell';
import { MemoryVfs } from '@riftydev/vfs';
import { createMemoryFs } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { createTestNpmPackageAcquisitionAuthority } from '../../packages/workbench/src/glue/npm-shell-command.test-fixture.ts';
import { createNpmShellCommand } from '../../packages/workbench/src/glue/npm-shell-command.ts';
import { runNestedShellCommand } from '../../packages/workbench/src/glue/run-nested-shell-command.ts';
import { extractNpm } from '../browser-unit/fixtures/npm-express/oracle.ts';

// Hang guard: a row is up to five npm processes.
vi.setConfig({ testTimeout: 60_000 });

const PUBLISHED: Readonly<Record<string, Readonly<Record<string, object>>>> = {
  plain: { '1.0.0': {}, '1.1.0': {}, '2.0.0': {} },
  host: { '1.0.0': { dependencies: { plain: '^1.0.0' } } },
  command: { '1.0.0': { bin: { run: 'index.js' } } },
  // fsevents' shape, and one optional everywhere.
  watcher: { '1.0.0': { optionalDependencies: { 'aix-only': '1.0.0' } } },
  'aix-only': { '1.0.0': { os: ['aix'], scripts: { install: 'exit 1' } } },
  peered: { '1.0.0': { peerDependencies: { plain: '^1.0.0' } } },
  'maybe-peer': {
    '1.0.0': {
      peerDependencies: { scripted: '^2.0.0' },
      peerDependenciesMeta: { scripted: { optional: true } },
    },
  },
  scripted: { '1.0.0': { scripts: { postinstall: 'echo made > made.txt' } } },
  broken: { '1.0.0': { scripts: { postinstall: 'exit 3' } } },
  fragile: {
    '1.0.0': { dependencies: { esbuild: '0.28.0' }, scripts: { postinstall: 'exit 4' } },
  },
  // Its tarball is gone from the registry.
  withdrawn: { '1.0.0': {} },
  // What stands in: bcryptjs, esbuild-wasm from its own tarball; without COI for one version only.
  bcrypt: { '6.0.0': { dependencies: { plain: '1.0.0' } } },
  bcryptjs: { '3.0.3': {} },
  esbuild: {
    '0.25.12': { bin: { esbuild: 'index.js' } },
    '0.28.0': { bin: { esbuild: 'index.js' }, scripts: { postinstall: 'exit 1' } },
  },
  'esbuild-wasm': { '0.28.0': { bin: { esbuild: 'bin/esbuild' } } },
};
const ESBUILD_WASM = new URL(
  './fixtures/registry/rollup-companions/packages/esbuild-wasm-0.28.0.tgz',
  import.meta.url,
);

let server: Server;
let origin = '';
let scratch = '';

beforeAll(async () => {
  const tarballs = new Map<string, Uint8Array>();
  const packuments = new Map<string, object>();
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/').slice(1);
    const tarball = tarballs.get(path);
    if (tarball) return response.end(tarball);
    const found = packuments.get(path);
    return response.writeHead(found ? 200 : 404).end(JSON.stringify(found ?? {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
  for (const [name, published] of Object.entries(PUBLISHED)) {
    const versions: Record<string, object> = {};
    for (const [version, fields] of Object.entries(published)) {
      const manifest = { name, version, ...fields };
      const files = { 'package.json': JSON.stringify(manifest), 'index.js': `// ${version}\n` };
      const members = Object.entries(files).flatMap(([file, text]) => {
        const body = new TextEncoder().encode(text);
        return [buildHeader(`package/${file}`, body.length), padToBlock(body)];
      });
      const bytes =
        name === 'esbuild-wasm'
          ? new Uint8Array(await readFile(ESBUILD_WASM))
          : await gzip(concat(...members, TAR_TRAILER));
      const path = `${name}/-/${version}.tgz`;
      if (name !== 'withdrawn') tarballs.set(path, bytes);
      const integrity = await computeIntegrity(bytes);
      versions[version] = { ...manifest, dist: { tarball: `${origin}/${path}`, integrity } };
    }
    const latest = Object.keys(published).at(-1);
    packuments.set(name, { name, 'dist-tags': { latest }, versions });
  }
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-ci-'));
  // Not the host's: the npm in Node 24.16.0 is 11.13.0.
  extractNpm(scratch);
  await mkdir(join(scratch, 'bin'));
  await symlink('../package/bin/npm-cli.js', join(scratch, 'bin/npm'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

type Files = Readonly<Record<string, string>>;
interface Outcome {
  readonly code: number;
  readonly output: string;
  /** The project's own files. */
  readonly own: Files;
  /** Below node_modules; of a launcher only that it is there. */
  readonly installed: Files;
  /** `node_modules/.package-lock.json`. */
  readonly record: Record<string, unknown> | null;
}
type Run = (files: Files, line: string) => Promise<Outcome>;

function outcome(code: number, output: string, files: Files): Outcome {
  const own: Record<string, string> = {};
  const installed: Record<string, string> = {};
  for (const [path, text] of Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (!path.startsWith('node_modules/')) own[path] = text;
    else if (path.includes('/.bin/')) installed[path] = '';
    else if (!/^node_modules\/\.(?:package-lock|rifty-install-stamp)\.json$/.test(path))
      installed[path] = text;
  }
  const record = files['node_modules/.package-lock.json'];
  return { code, output, own, installed, record: record ? JSON.parse(record) : null };
}

const npm: Run = async (files, line) => {
  const cwd = await mkdtemp(join(scratch, 'app-'));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), text);
  }
  const env = {
    PATH: `${join(scratch, 'bin')}:${process.env.PATH}`,
    HOME: scratch,
    npm_config_registry: origin,
    npm_config_cache: join(scratch, 'cache'),
    npm_config_update_notifier: 'false',
    npm_config_fetch_retries: '0',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  };
  const [code, output] = await new Promise<[number, string]>((resolve) => {
    execFile('/bin/sh', ['-c', line], { cwd, env, timeout: 30_000 }, (error, stdout, stderr) =>
      resolve([error ? Number(error.code ?? Number.NaN) : 0, `${stdout}${stderr}`]),
    );
  });
  const after: Record<string, string> = {};
  for (const entry of await readdir(cwd, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    after[path.slice(cwd.length + 1)] = await readFile(path, 'utf8');
  }
  return outcome(code, output, after);
};

const riftyOn =
  (runtimeTier: 'coi' | 'no-coi'): Run =>
  async (files, line) => {
    const { vfs, fsSync: fileSystem } = createMemoryFs();
    await vfs.mkdir('/project', { recursive: true });
    for (const [path, text] of Object.entries(files)) {
      await vfs.mkdir(dirname(`/project/${path}`), { recursive: true });
      await vfs.writeFile(`/project/${path}`, text);
    }
    const deps = {
      vfs,
      runtimeTier,
      registry: new RegistryClient({ baseUrl: origin, maxRetries: 0 }),
      runScript: (
        _name: string,
        command: string,
        ctx: Parameters<typeof runNestedShellCommand>[2],
      ) => runNestedShellCommand(new Shell({ cwd: ctx.cwd, env: ctx.env }), command, ctx),
      packageScripts: {
        run: async (
          command: string,
          at: { cwd: string; env: Readonly<Record<string, string>> },
        ) => {
          const shell = new Shell({ cwd: at.cwd, env: { ...at.env }, fileSystem, shName: 'sh' });
          const { exitCode: code, stdout, stderr } = await shell.run(command);
          return { code, signal: null, stdout, stderr } as ProcessExit & {
            stdout: string;
            stderr: string;
          };
        },
        rename: async (from: string, to: string) => fileSystem.renameSync(from, to),
        remove: (path: string) => vfs.rm(path, { recursive: true, force: true }),
        toGuestPath: (path: string) => path,
      },
    };
    const packageAcquisitionAuthority = createTestNpmPackageAcquisitionAuthority(deps);
    const shell = new Shell({ cwd: '/project' });
    shell.registerCommand('npm', createNpmShellCommand({ ...deps, packageAcquisitionAuthority }));
    const { exitCode, stdout, stderr } = await shell.run(line);
    await packageAcquisitionAuthority.quiesce();
    const after: Record<string, string> = {};
    const walk = async (at: string): Promise<void> => {
      for (const { name, isDirectory } of await vfs.readdir(`/project/${at}`)) {
        if (isDirectory) await walk(`${at}${name}/`);
        else after[`${at}${name}`] = await vfs.readFileText(`/project/${at}${name}`);
      }
    };
    await walk('');
    return outcome(exitCode, `${stdout}${stderr}`, after);
  };
const rifty = riftyOn('coi');

const manifest = (fields: object) =>
  `${JSON.stringify({ name: 'app', version: '1.0.0', ...fields }, null, 2)}\n`;
const STALE = { 'node_modules/stale/index.js': 'stale', 'node_modules/.cache/x': 'x' };

/** A checkout with npm's own lock, and a `node_modules` of something else. */
async function locked(fields: object, now: object = fields, flag = ''): Promise<Files> {
  const { own, code, output } = await npm(
    { 'package.json': manifest(fields) },
    `npm install --ignore-scripts --package-lock-only ${flag}`,
  );
  expect(code, output).toBe(0);
  return { ...own, 'package.json': manifest(now), ...STALE };
}

/** `peered` wants `plain` 1. */
const conflict = { dependencies: { peered: '1.0.0', plain: '2.0.0' } };

describe('installs what the lock says and changes neither file', () => {
  const rows: readonly [string, () => Promise<Files>, string?][] = [
    [
      'every kind of dependency',
      () =>
        locked({
          dependencies: { host: '1.0.0', command: '1.0.0', watcher: '1.0.0', x: 'npm:plain@2.0.0' },
          devDependencies: { peered: '1.0.0' },
          optionalDependencies: { 'maybe-peer': '1.0.0' },
        }),
    ],
    [
      'a range moved within what the lock has',
      () => locked({ dependencies: { plain: '^1.0.0' } }, { dependencies: { plain: '^1.1.0' } }),
    ],
    [
      'a dependency that left package.json',
      () =>
        locked(
          { dependencies: { plain: '1.0.0', command: '1.0.0' } },
          { dependencies: { command: '1.0.0' } },
        ),
    ],
    ['the last dependency left', () => locked({ dependencies: { plain: '1.0.0' } }, {})],
    ['a project with no dependencies', () => locked({})],
    [
      'another name and version of the project',
      () =>
        locked(
          { dependencies: { plain: '1.0.0' } },
          { version: '2.0.0', dependencies: { plain: '1.0.0' } },
        ),
    ],
    [
      'an override the lock was made with',
      () => locked({ dependencies: { host: '1.0.0' }, overrides: { plain: '1.0.0' } }),
    ],
    [
      'a lock on one line',
      async () => {
        const files = await locked({ dependencies: { plain: '1.0.0' } });
        return {
          ...files,
          'package-lock.json': JSON.stringify(JSON.parse(files['package-lock.json']!)),
        };
      },
    ],
    [
      'words after the command',
      () => locked({ dependencies: { plain: '1.0.0' } }),
      'npm clean-install host',
    ],
    [
      '--ignore-scripts',
      () => locked({ scripts: { prepare: 'exit 1' }, dependencies: { broken: '1.0.0' } }),
      'npm ci --ignore-scripts',
    ],
    [
      'ignore-scripts in .npmrc',
      async () => ({
        ...(await locked({ scripts: { prepare: 'exit 1' }, dependencies: { broken: '1.0.0' } })),
        '.npmrc': 'ignore-scripts=true\n',
      }),
    ],
    [
      'a lock made under legacy-peer-deps, which .npmrc has',
      async () => ({
        ...(await locked(conflict, conflict, '--legacy-peer-deps')),
        '.npmrc': 'legacy-peer-deps=true\n',
      }),
    ],
    [
      '--legacy-peer-deps over a lock without the peer',
      () => locked({ dependencies: { peered: '1.0.0' } }, undefined, '--legacy-peer-deps'),
      'npm ci --legacy-peer-deps',
    ],
    ['--force', () => locked(conflict, conflict, '--force'), 'npm ci --force'],
  ];
  it.each(rows)('%s', async (_, project, line = 'npm ci') => {
    const files = await project();
    const [real, ours] = [await npm(files, line), await rifty(files, line)];
    expect(real.code, real.output).toBe(0);
    expect(ours.code, ours.output).toBe(0);
    expect(ours.output).not.toContain('WARNING');
    expect(real.own['package-lock.json']).toBe(files['package-lock.json']);
    expect(ours.own).toEqual(real.own);
    expect(ours.installed).toEqual(real.installed);
    // npm's names the project as the lock does; nothing reads that.
    expect(ours.record?.packages).toEqual(real.record?.packages);
    expect(ours.installed).not.toHaveProperty(['node_modules/stale/index.js']);
  });
});

/** npm's words up to its usage text. */
const refusal = ({ output }: Outcome) =>
  /npm error code EUSAGE\n.*?\n(?=npm error\nnpm error Clean install)/s.exec(output)?.[0] ?? '?';

describe('refuses a lock it cannot install, before it touches node_modules', () => {
  const plain = { dependencies: { plain: '1.0.0' } };
  const rows: readonly [string, () => Promise<Files>][] = [
    ['no lock', async () => ({ 'package.json': manifest(plain), ...STALE })],
    [
      'a lock that is not JSON',
      async () => ({
        ...(await locked(plain)),
        'package-lock.json': '{ "lockfileVersion": 3, <<<<<<< HEAD',
      }),
    ],
    ['another version', () => locked(plain, { dependencies: { plain: '2.0.0' } })],
    [
      'packages the lock does not have',
      () =>
        locked(plain, {
          ...plain,
          devDependencies: { command: '1.0.0' },
          optionalDependencies: { watcher: '1.0.0' },
        }),
    ],
    [
      'both at once',
      () => locked(plain, { dependencies: { plain: '1.1.0', host: '1.0.0', command: '1.0.0' } }),
    ],
    ['an alias', () => locked(plain, { dependencies: { plain: '1.0.0', x: 'npm:plain@2.0.0' } })],
    [
      'an override',
      () =>
        locked(
          { dependencies: { host: '1.0.0' } },
          { dependencies: { host: '1.0.0' }, overrides: { plain: '1.0.0' } },
        ),
    ],
    [
      'a replaced package',
      () => locked(plain, { dependencies: { plain: '1.0.0', bcrypt: '6.0.0' } }),
    ],
  ];
  it.each(rows)('%s', async (_, project) => {
    const files = await project();
    const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
    expect(real.code).toBe(1);
    expect(ours.output, real.output).toContain(refusal(real));
    expect(ours.code).toBe(1);
    expect({ ...ours.own, ...ours.installed }).toEqual(files);
    expect({ ...real.own, ...real.installed }).toEqual(files);
    for (const run of [npm, rifty]) {
      const silent = await run(files, 'npm ci --silent');
      expect([silent.code, silent.output]).toEqual([1, '']);
    }
  });

  it('a lock made under --legacy-peer-deps, without it: as npm', async () => {
    for (const fields of [conflict, { dependencies: { peered: '1.0.0' } }]) {
      const files = await locked(fields, fields, '--legacy-peer-deps');
      const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
      const said = ({ output }: Outcome) => /\b(?:ERESOLVE|EUSAGE)\b/.exec(output)?.[0];
      expect([ours.code, said(ours)], ours.output).toEqual([real.code, said(real)]);
      expect(ours.installed).toEqual(real.installed);
    }
  });

  it('npm-shrinkwrap.json, which rifty does not read, by its name', async () => {
    const { 'package-lock.json': lock, ...files } = await locked(plain);
    const project = { ...files, 'npm-shrinkwrap.json': lock! };
    expect((await npm(project, 'npm ci')).code).toBe(0);
    const ours = await rifty(project, 'npm ci');
    expect([ours.code, ours.output]).toEqual([1, expect.stringContaining('npm-shrinkwrap')]);
    expect({ ...ours.own, ...ours.installed }).toEqual(project);
  });

  // `omit-lockfile-registry-resolved` leaves the address out.
  it.each([
    ['', ''],
    [', which has no address', '--omit-lockfile-registry-resolved'],
  ])('[fault: corrupt-input] a tarball unlike the lock%s', async (_, flag) => {
    const files = await locked(plain, plain, flag);
    const lock = JSON.parse(files['package-lock.json']!);
    expect('resolved' in lock.packages['node_modules/plain']).toBe(flag === '');
    lock.packages['node_modules/plain'].integrity = await computeIntegrity(new Uint8Array([1]));
    const project = { ...files, 'package-lock.json': JSON.stringify(lock) };
    const [real, ours] = [await npm(project, 'npm ci'), await rifty(project, 'npm ci')];
    expect([real.code, ours.code]).toEqual([1, 1]);
    expect(real.output).toContain('EINTEGRITY');
    expect(ours.output).toContain('integrity mismatch for plain');
    // npm has emptied node_modules by then.
    expect({ ...ours.own, ...ours.installed }).toEqual(project);
  });
});

it('[fault: network] an optional package that is installed and cannot be fetched again leaves', async () => {
  const optionalDependencies = { withdrawn: '1.0.0' };
  const files = await locked({ dependencies: { plain: '^1.0.0' }, optionalDependencies });
  const project = {
    ...files,
    'node_modules/withdrawn/package.json': '{"name":"withdrawn","version":"1.0.0"}',
  };
  const [real, ours] = [await npm(project, 'npm ci'), await rifty(project, 'npm ci')];
  expect([real.code, ours.code], ours.output).toEqual([0, 0]);
  expect(Object.keys(real.installed)).toEqual([
    'node_modules/plain/index.js',
    'node_modules/plain/package.json',
  ]);
  expect(ours.installed).toEqual(real.installed);
  expect(ours.own).toEqual(real.own);
  expect(ours.record).toEqual(real.record);
});

it('runs the scripts of packages, then of the project, all of them every time', async () => {
  const events = ['preinstall', 'install', 'postinstall', 'prepublish', 'prepare', 'postprepare'];
  const scripts = Object.fromEntries(
    events.map((event) => [event, `echo "said $npm_lifecycle_event of $npm_command"`]),
  );
  const files = await locked({ scripts, dependencies: { scripted: '1.0.0' } });
  const said = ({ output }: Outcome) => output.match(/^said .*$/gm);
  for (const run of [npm, rifty]) {
    const first = await run(files, 'npm ci');
    expect(first.code, first.output).toBe(0);
    expect(said(first)).toEqual(events.map((event) => `said ${event} of ci`));
    const made = 'node_modules/scripted/made.txt';
    expect(first.installed[made]).toBe('made\n');
    const again = await run({ ...first.own, ...first.installed, [made]: 'edited' }, 'npm ci');
    expect(again.installed[made], again.output).toBe('made\n');
    expect(again.own).toEqual(first.own);
  }
});

it('a script that fails ends it with that code and leaves no package', async () => {
  const files = await locked({ dependencies: { broken: '1.0.0', plain: '1.0.0' } });
  const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
  expect([real.code, real.installed]).toEqual([3, {}]);
  expect([ours.code, ours.installed, ours.record], ours.output).toEqual([3, {}, null]);
  expect(ours.own).toEqual(real.own);
});

it("the project's own script that fails ends it with that code and leaves the packages", async () => {
  const scripts = { prepare: 'exit 5' };
  const files = await locked({ scripts, dependencies: { plain: '1.0.0' } });
  const [real, ours] = [await npm(files, 'npm ci'), await rifty(files, 'npm ci')];
  expect([real.code, ours.code], ours.output).toEqual([5, 5]);
  expect(real.installed).toHaveProperty(['node_modules/plain/package.json']);
  expect(ours.installed).toEqual(real.installed);
  expect(ours.own).toEqual(real.own);
});

it.each([
  ['addresses', []],
  ['addresses and integrity', ['integrity']],
])("a lock without %s: the packages and edges are the lock's", async (_, without) => {
  const fields = { dependencies: { host: '1.0.0' } };
  const files = await locked(fields, fields, '--omit-lockfile-registry-resolved');
  const lock = JSON.parse(files['package-lock.json']!);
  // As a registry whose metadata now says more than it did when the lock was made.
  for (const field of ['dependencies', ...without])
    Reflect.deleteProperty(lock.packages['node_modules/host'], field);
  Reflect.deleteProperty(lock.packages, 'node_modules/plain');
  const project = { ...files, 'package-lock.json': JSON.stringify(lock) };
  const [real, ours] = [await npm(project, 'npm ci'), await rifty(project, 'npm ci')];
  expect([real.code, ours.code], real.output + ours.output).toEqual([0, 0]);
  expect(real.installed).not.toHaveProperty(['node_modules/plain/package.json']);
  expect(ours.installed).toEqual(real.installed);
  expect(ours.own).toEqual(real.own);
});

describe('with a replaced package', () => {
  const replaced = { dependencies: { bcrypt: '^6.0.0', esbuild: '^0.28.0', command: '1.0.0' } };

  it("keeps npm's lock; what stands in for the package is in node_modules", async () => {
    const files = await locked(replaced);
    const ours = await rifty(files, 'npm ci');
    expect(ours.code, ours.output).toBe(0);
    expect(ours.output).toContain('bcryptjs@3.0.3');
    expect(ours.own).toEqual({
      'package.json': files['package.json'],
      'package-lock.json': files['package-lock.json'],
    });
    expect(ours.installed).toHaveProperty(['node_modules/esbuild-wasm/esbuild.wasm']);
    const { packages } = JSON.parse(files['package-lock.json']!);
    const there = ours.record?.packages as Record<string, { version: string }>;
    for (const path of Object.keys(packages).filter(Boolean))
      expect(there[path]?.version, path).toBe(packages[path].version);

    const { substitutions } = planShadowSubstitutionsFromLockfile(ours.record);
    expect(substitutions.map(({ trigger }) => trigger.name)).toEqual(['esbuild']);

    // A later `npm install` finds the same tree.
    const after = { ...ours.own, ...ours.installed };
    const installed = await rifty(after, 'npm install');
    expect(installed.installed).toEqual(ours.installed);
    const own = installed.own['package-lock.json']!;
    for (const [path, entry] of Object.entries(packages))
      expect(JSON.parse(own).packages[path], path).toMatchObject(entry as object);

    // Its lock, with the substitute in it, is one both take.
    const written = { ...files, ...installed.own };
    for (const run of [npm, rifty]) {
      const again = await run(written, 'npm ci --ignore-scripts');
      expect(again.code, again.output).toBe(0);
      expect(again.own).toEqual(installed.own);
      if (run === rifty) expect(again.installed).toEqual(ours.installed);
    }
  });

  it.each([
    ['npm uninstall bcrypt esbuild', replaced],
    ['npm install', { dependencies: { command: '1.0.0' } }],
  ])('what stood in for a package leaves with it: %s', async (line, now) => {
    const { own, installed, record } = await rifty(await locked(replaced), 'npm ci');
    expect(installed).toHaveProperty(['node_modules/bcryptjs/package.json']);
    const project = {
      ...{ ...own, ...installed, 'package.json': manifest(now) },
      'node_modules/.package-lock.json': JSON.stringify(record),
    };
    const after = await rifty(project, line);
    expect(after.code, after.output).toBe(0);
    expect(Object.keys(after.installed)).toEqual([
      'node_modules/.bin/run',
      'node_modules/command/index.js',
      'node_modules/command/package.json',
    ]);
  });

  it('[fault: network] names the project lock when its substitute does not come', async () => {
    const { own } = await rifty(await locked(replaced), 'npm install --ignore-scripts');
    const lock = JSON.parse(own['package-lock.json']!);
    lock.packages['node_modules/esbuild-wasm'].resolved = `${origin}/gone.tgz`;
    const files = { ...own, 'package-lock.json': JSON.stringify(lock) };
    const ours = await rifty(files, 'npm ci');
    expect(ours.code).toBe(1);
    expect(ours.output).toContain('esbuild-wasm');
    expect(ours.output).not.toContain('Eddy');
  });

  it('its record names no substitute that left with a failed optional package', async () => {
    const files = await locked({ optionalDependencies: { fragile: '1.0.0' } });
    const ours = await rifty(files, 'npm ci');
    expect(ours.code, ours.output).toBe(0);
    expect(ours.installed).toEqual({});
    expect(planShadowSubstitutionsFromLockfile(ours.record).substitutions).toEqual([]);
  });

  it('never picks another version than the lock has', async () => {
    const files = await locked({ dependencies: { esbuild: '^0.25.0' } });
    const ours = await riftyOn('no-coi')(files, 'npm ci');
    expect(ours.code).toBe(1);
    expect(ours.output).toContain('esbuild');
    expect(ours.output).toContain('0.25.12');
    expect({ ...ours.own, ...ours.installed }).toEqual(files);
  });
});

it('install({ frozenLockfile, updateNames }) refreshes nothing', async () => {
  const files = await locked(
    { dependencies: { plain: '1.0.0' } },
    { dependencies: { plain: '^1.0.0' } },
  );
  const vfs = new MemoryVfs();
  await vfs.mkdir('/project', { recursive: true });
  for (const name of ['package.json', 'package-lock.json'])
    await vfs.writeFile(`/project/${name}`, files[name]!);
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const options = { vfs, registry, cwd: '/project', frozenLockfile: true, updateNames: ['plain'] };
  const { packages } = await install(options as Parameters<typeof install>[0]);
  expect(packages.map(({ version }) => version)).toEqual(['1.0.0']);
});
