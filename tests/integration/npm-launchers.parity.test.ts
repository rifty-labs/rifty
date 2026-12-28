/**
 * Who owns `node_modules/.bin/<command>`, by the host's npm and by rifty's over one local registry:
 * two packages with one command, then adds, version changes and removals over the same tree.
 */
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from 'node:fs/promises';
import { type Server, createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RegistryClient, computeIntegrity, install } from '@riftydev/npm-client';
import { MemoryVfs, type Vfs, syncMirror } from '@riftydev/vfs';
import { resetSyncMirror } from '@riftydev/vfs/internal';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from '../../packages/npm-client/src/_test-fixtures/tar-builder.ts';
import { SyncMirrorVfs } from '../../packages/workbench/src/glue/sync-mirror-vfs.ts';

type Commands = readonly string[];
const PUBLISHED: Readonly<Record<string, Readonly<Record<string, Commands>>>> = {
  jest: { '1.0.0': ['jest'], '1.1.0': ['jest'], '2.0.0': [] },
  'jest-cli': { '1.0.0': ['jest'], '1.1.0': ['jest'], '2.0.0': ['jest-next'] },
  a_a: { '1.0.0': ['shared'] },
  'a-a': { '1.0.0': ['shared'] },
  '@zz/provider': { '1.0.0': ['shared'] },
  single: { '1.0.0': ['single', 'second'], '2.0.0': ['single'] },
  plain: { '1.0.0': [] },
  'dir-bin': { '1.0.0': [] },
  'archive-bin': { '1.0.0': [] },
  broken: { '1.0.0': ['broken'] },
  gone: { '1.0.0': [], '1.1.0': [] },
  tagged: { '1.0.0': [], '1.1.0': [], '1.2.0': [], '2.0.0': [] },
};
/** Its one command names a file the tarball lacks. */
const NO_TARGET = 'broken';
/** It names its commands by directory, which npm reads when publishing and not when installing. */
const DIR_BIN = 'dir-bin';
/** Its tarball names a command, its registry entry does not. */
const ARCHIVE_BIN = 'archive-bin';
const LATEST: Readonly<Record<string, string>> = {
  tagged: '1.1.0',
  // Not among the published ones.
  gone: '1.9.0',
};

function makeTarball(files: Readonly<Record<string, string>>): Promise<Uint8Array> {
  const entries = Object.entries(files).flatMap(([path, text]) => {
    const bytes = new TextEncoder().encode(text);
    return [buildHeader(path, bytes.length), padToBlock(bytes)];
  });
  return gzip(concat(...entries, TAR_TRAILER));
}

let server: Server;
let origin = '';
let scratch = '';

beforeAll(async () => {
  const tarballs = new Map<string, Uint8Array>();
  const packuments = new Map<string, object>();
  const addresses: { tarball: string }[] = [];
  for (const [name, published] of Object.entries(PUBLISHED)) {
    const versions: Record<string, object> = {};
    for (const [version, commands] of Object.entries(published)) {
      const bin = Object.fromEntries(commands.map((command) => [command, `${command}.js`]));
      const manifest =
        name === DIR_BIN ? { name, version, directories: { bin: 'bin' } } : { name, version, bin };
      const bytes = await makeTarball({
        'package/package.json': JSON.stringify(
          name === ARCHIVE_BIN ? { name, version, bin: { tool: 'bin/tool' } } : manifest,
        ),
        ...(name === DIR_BIN || name === ARCHIVE_BIN ? { 'package/bin/tool': '' } : {}),
        ...Object.fromEntries(
          commands
            .filter(() => name !== NO_TARGET)
            .map((command) => [
              `package/${command}.js`,
              command === 'jest' ? '// identical' : `// ${name}`,
            ]),
        ),
      });
      const path = `/${name}/-/${version}.tgz`;
      tarballs.set(path, bytes);
      const dist = { tarball: path, integrity: await computeIntegrity(bytes) };
      addresses.push(dist);
      versions[version] = { ...manifest, dist };
    }
    const latest = LATEST[name] ?? Object.keys(published).at(-1);
    packuments.set(`/${name}`, { name, 'dist-tags': { latest }, versions });
  }
  server = createServer((request, response) => {
    const path = decodeURIComponent(request.url ?? '/');
    const packument = packuments.get(path);
    if (packument) return response.end(JSON.stringify(packument));
    const tarball = tarballs.get(path);
    return tarball ? response.end(tarball) : response.writeHead(404).end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no registry address');
  origin = `http://127.0.0.1:${address.port}`;
  for (const dist of addresses) dist.tarball = `${origin}${dist.tarball}`;
  scratch = await mkdtemp(join(tmpdir(), 'rifty-npm-launchers-'));
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
});

type Dependencies = Readonly<Record<string, string>>;
/** `command` → the package it runs. */
type Launchers = Readonly<Record<string, string>>;
/** One project: `run` installs the given dependencies over what the last call left. */
interface Client {
  run(dependencies: Dependencies): Promise<Launchers>;
  remove(path: string): Promise<void>;
  read(path: string): Promise<string>;
  write(path: string, text: string): Promise<void>;
}

const manifest = (dependencies: Dependencies) =>
  JSON.stringify({ name: 'app', version: '1.0.0', dependencies });
const ownerIn = (target: string) => /\.\.\/((?:@[^/]+\/)?[^/]+)\//u.exec(target)?.[1] ?? target;

// Hang guard: a row is up to five npm processes, five rows at once.
const ROW = { timeout: 60_000 };

let projects = 0;
async function npm(): Promise<Client> {
  const cwd = join(scratch, String(projects++));
  await mkdir(cwd);
  return {
    async run(dependencies) {
      await writeFile(join(cwd, 'package.json'), manifest(dependencies));
      await new Promise<void>((resolve, reject) => {
        execFile(
          'npm',
          ['install', '--no-audit', '--no-fund'],
          {
            cwd,
            timeout: 30_000,
            env: {
              PATH: process.env.PATH,
              HOME: scratch,
              npm_config_registry: origin,
              npm_config_cache: join(cwd, '.cache'),
              npm_config_update_notifier: 'false',
              npm_config_fetch_retries: '0',
            },
          },
          (error, stdout, stderr) =>
            error ? reject(new Error(`${stdout}${stderr}`, { cause: error })) : resolve(),
        );
      });
      const bin = join(cwd, 'node_modules/.bin');
      const commands = await readdir(bin).catch(() => [] as string[]);
      return Object.fromEntries(
        await Promise.all(
          commands.map(async (name) => [name, ownerIn(await readlink(join(bin, name)))]),
        ),
      );
    },
    remove: (path) => rm(join(cwd, path), { recursive: true }),
    read: (path) => readFile(join(cwd, path), 'utf8'),
    write: (path, text) => writeFile(join(cwd, path), text),
  };
}

async function rifty(vfs: Vfs = new MemoryVfs(), signal?: AbortSignal): Promise<Client> {
  await vfs.mkdir('/project', { recursive: true });
  const registry = new RegistryClient({ baseUrl: origin, maxRetries: 0 });
  const bin = '/project/node_modules/.bin';
  return {
    async run(dependencies) {
      await vfs.writeFile('/project/package.json', manifest(dependencies));
      await install({ vfs, cwd: '/project', registry, ...(signal ? { signal } : {}) });
      const commands = (await vfs.exists(bin)) ? await vfs.readdir(bin) : [];
      return Object.fromEntries(
        await Promise.all(
          commands.map(async ({ name }) => [name, ownerIn(await vfs.readlink(`${bin}/${name}`))]),
        ),
      );
    },
    remove: (path) => vfs.rm(`/project/${path}`, { recursive: true }),
    read: (path) => vfs.readFileText(`/project/${path}`),
    write: (path, text) => vfs.writeFile(`/project/${path}`, text),
  };
}

const unlisted = { [DIR_BIN]: '1.0.0', [ARCHIVE_BIN]: '1.0.0' };
const jest = (version: string) => ({ jest: version });
const cli = (version: string) => ({ 'jest-cli': version });
const both = { ...jest('1.0.0'), ...cli('1.0.0') };

type Step =
  /** One `npm install` of these dependencies and the launchers npm leaves. */
  | readonly [Dependencies, Launchers]
  | { readonly rm: string }
  /** `git pull`: the lock npm wrote for these dependencies elsewhere, over this tree. */
  | { readonly pull: Dependencies };
const HISTORIES: readonly { readonly name: string; readonly steps: readonly Step[] }[] = [
  { name: 'a fresh install of two claimants', steps: [[both, { jest: 'jest' }]] },
  {
    name: 'three claimants, in path order',
    steps: [
      [{ 'a-a': '1.0.0', a_a: '1.0.0' }, { shared: 'a_a' }],
      [{ 'a-a': '1.0.0', a_a: '1.0.0', '@zz/provider': '1.0.0' }, { shared: '@zz/provider' }],
      { rm: 'node_modules' },
      [{ 'a-a': '1.0.0', a_a: '1.0.0', '@zz/provider': '1.0.0' }, { shared: '@zz/provider' }],
    ],
  },
  {
    name: 'a claimant added second takes the command, until a clean tree',
    steps: [
      [jest('1.0.0'), { jest: 'jest' }],
      [both, { jest: 'jest-cli' }],
      [both, { jest: 'jest-cli' }],
      { rm: 'node_modules' },
      [both, { jest: 'jest' }],
    ],
  },
  {
    name: 'a claimant changed last takes the command',
    steps: [
      [both, { jest: 'jest' }],
      [{ ...jest('1.0.0'), ...cli('1.1.0') }, { jest: 'jest-cli' }],
      [{ ...jest('1.1.0'), ...cli('1.1.0') }, { jest: 'jest' }],
      [{ ...jest('1.1.0'), ...cli('1.1.0'), plain: '1.0.0' }, { jest: 'jest' }],
    ],
  },
  {
    name: 'the holder keeps the command without a lock',
    steps: [
      [jest('1.0.0'), { jest: 'jest' }],
      [both, { jest: 'jest-cli' }],
      { rm: 'package-lock.json' },
      [both, { jest: 'jest-cli' }],
    ],
  },
  {
    name: 'a claimant whose directory was deleted takes the command',
    steps: [
      [both, { jest: 'jest' }],
      { rm: 'node_modules/jest-cli' },
      [both, { jest: 'jest-cli' }],
    ],
  },
  {
    name: 'a claimant changed by a pulled lock takes the command',
    steps: [
      [both, { jest: 'jest' }],
      { pull: { ...jest('1.0.0'), ...cli('1.1.0') } },
      [{ ...jest('1.0.0'), ...cli('1.1.0') }, { jest: 'jest-cli' }],
    ],
  },
  {
    name: 'commands only the tarball names, by `bin` or `directories.bin`',
    steps: [[unlisted, {}], [unlisted, {}], { rm: 'node_modules' }, [unlisted, {}]],
  },
  {
    name: 'a command whose file the tarball lacks',
    steps: [
      [{ broken: '1.0.0', plain: '1.0.0' }, {}],
      [{ broken: '1.0.0', plain: '1.0.0' }, {}],
    ],
  },
  {
    name: 'one claimant replaced by the other',
    steps: [
      [jest('1.0.0'), { jest: 'jest' }],
      [cli('1.0.0'), { jest: 'jest-cli' }],
    ],
  },
  {
    name: 'a removed package',
    steps: [
      [
        { single: '1.0.0', plain: '1.0.0' },
        { single: 'single', second: 'single' },
      ],
      [{ plain: '1.0.0' }, {}],
    ],
  },
  {
    name: 'a version that drops one command, then a downgrade',
    steps: [
      [{ single: '1.0.0' }, { single: 'single', second: 'single' }],
      [{ single: '2.0.0' }, { single: 'single' }],
      [{ single: '1.0.0' }, { single: 'single', second: 'single' }],
    ],
  },
];

it.concurrent.each(HISTORIES)('$name', ROW, async ({ steps }) => {
  const clients = [await npm(), await rifty()] as const;
  for (const step of steps) {
    if ('rm' in step) {
      await Promise.all(clients.map((client) => client.remove(step.rm)));
      continue;
    }
    if ('pull' in step) {
      const elsewhere = await npm();
      await elsewhere.run(step.pull);
      const lock = await elsewhere.read('package-lock.json');
      await Promise.all(clients.map((client) => client.write('package-lock.json', lock)));
      continue;
    }
    const [dependencies, expected] = step;
    const [oracle, actual] = await Promise.all(clients.map((client) => client.run(dependencies)));
    expect(oracle, 'npm').toEqual(expected);
    expect(actual, 'rifty').toEqual(oracle);
  }
});

// npm drops the launcher with either claimant and links the survivor on its next install; rifty at once.
it.each([
  ['the owner removed', cli('1.0.0'), 'jest-cli'],
  ['the other claimant removed', jest('1.0.0'), 'jest'],
  ['the other claimant without the command', { ...jest('1.0.0'), ...cli('2.0.0') }, 'jest'],
] as const)('the survivor of two claimants: %s', ROW, async (_name, rest, survivor) => {
  const [real, ours] = [await npm(), await rifty()];
  await Promise.all([real.run(both), ours.run(both)]);
  expect(await real.run(rest)).not.toHaveProperty('jest');
  const settled = await real.run(rest);
  expect(settled).toMatchObject({ jest: survivor });
  expect(await ours.run(rest)).toEqual(settled);
  expect(await ours.run(rest)).toEqual(settled);
  // Added back, the claimant that went is the one this install adds (rifty left its directory).
  const back = await real.run(both);
  expect(await ours.run(both)).toEqual(back);
});

it('`latest` wins over a higher version of the range, as npm picks', ROW, async () => {
  await Promise.all(
    (
      [
        ['tagged', '^1', '1.1.0'],
        ['tagged', '1 - 2', '1.1.0'],
        ['tagged', '>=1.2', '2.0.0'],
        ['tagged', '~1.2', '1.2.0'],
        ['gone', '^1', '1.1.0'],
        ['gone', '*', '1.1.0'],
      ] as const
    ).map(async ([name, range, version]) => {
      for (const client of [await npm(), await rifty()]) {
        await client.run({ [name]: range });
        const lock = JSON.parse(await client.read('package-lock.json'));
        expect(lock.packages[`node_modules/${name}`].version, `${name}@${range}`).toBe(version);
      }
    }),
  );
});

it('a tree npm wrote: its link names the holder', ROW, async () => {
  const real = await npm();
  await real.run(jest('1.0.0'));
  await real.run(both);
  resetSyncMirror();
  const fs = syncMirror();
  const packages = ['jest', 'jest-cli'].map((name) => `node_modules/${name}`);
  for (const dir of packages) fs.mkdirSync(`/project/${dir}`, { recursive: true });
  const files = packages.flatMap((dir) => [`${dir}/package.json`, `${dir}/jest.js`]);
  for (const path of ['package-lock.json', ...files]) {
    fs.writeFileSync(`/project/${path}`, new TextEncoder().encode(await real.read(path)));
  }
  fs.mkdirSync('/project/node_modules/.bin', { recursive: true });
  fs.symlinkSync('../jest-cli/jest.js', '/project/node_modules/.bin/jest');
  const ours = await rifty(new SyncMirrorVfs());
  expect(await real.run(both)).toEqual({ jest: 'jest-cli' });
  expect(await ours.run(both)).toEqual({ jest: 'jest-cli' });
  expect(await ours.read('node_modules/jest-cli/jest.js')).toBe('// identical');
  expect(await ours.read('node_modules/jest/jest.js')).toBe('// identical');
  // A previous npm-client launcher names the same holder even when the programs match.
  await ours.remove('node_modules/.bin/jest');
  await ours.write(
    'node_modules/.bin/jest',
    "#!/usr/bin/env node\nimport('../jest-cli/jest.js');\n",
  );
  expect(await ours.run(both)).toEqual({ jest: 'jest-cli' });
  expect(await ours.read('node_modules/jest-cli/jest.js')).toBe('// identical');
});

it('[fault: torn-state] an install that fails keeps the launchers it would delete', async () => {
  class FullVfs extends MemoryVfs {
    isFull = false;
    override async symlink(target: string, path: string) {
      if (this.isFull && path.endsWith('/.bin/jest'))
        throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' });
      await super.symlink(target, path);
    }
  }
  const vfs = new FullVfs();
  const client = await rifty(vfs);
  const before = await client.run({ single: '1.0.0' });
  vfs.isFull = true;
  await expect(client.run(jest('1.0.0'))).rejects.toMatchObject({ code: 'ENOSPC' });
  vfs.isFull = false;
  expect(await vfs.readlink('/project/node_modules/.bin/single')).toContain('../single/single.js');
  expect(await client.run({ single: '1.0.0' })).toEqual(before);
});

it('[fault: torn-state] an abort stops the deletion of launchers; the next install finishes it', async () => {
  const controller = new AbortController();
  class AbortingVfs extends MemoryVfs {
    armed = false;
    override async rm(path: string, options?: { recursive?: boolean; force?: boolean }) {
      await super.rm(path, options);
      // Its package's directory goes earlier.
      if (this.armed && path.includes('/.bin/')) controller.abort();
    }
  }
  const vfs = new AbortingVfs();
  await (await rifty(vfs)).run({ single: '1.0.0' });
  vfs.armed = true;
  await expect((await rifty(vfs, controller.signal)).run({})).rejects.toMatchObject({
    name: 'AbortError',
  });
  expect(await vfs.readdir('/project/node_modules/.bin')).toHaveLength(1);
  expect(await (await rifty(vfs)).run({})).toEqual({});
});
