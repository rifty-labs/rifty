/** An install over a tree nothing vouches for (another session, no install stamp): what one cut off
 * left, and what reading the tree costs. */
import type { Vfs } from '@riftydev/vfs';
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from './_test-fixtures/tar-builder.ts';
import type { InstallScriptHost } from './install-scripts.ts';
import { install } from './installer.ts';
import { type Packument, RegistryClient, type VersionManifest } from './registry.ts';
import { computeIntegrity } from './tarball-integrity.ts';

const CWD = '/app';
type Files = Readonly<Record<string, string>>;
interface Published {
  readonly manifest: Record<string, unknown>;
  readonly files: Files;
}
const bundling = (version: string): Published => ({
  manifest: { bundleDependencies: ['inner'], dependencies: { inner: version } },
  files: {
    'index.js': `of ${version}`,
    'node_modules/inner/package.json': JSON.stringify({ name: 'inner', version }),
    'node_modules/inner/x.js': `of ${version}`,
  },
});
const tool = (version: string): Published => ({
  manifest: { bin: { tool: 'cli.js' } },
  files: {
    'cli.js': `#!/usr/bin/env node\n// ${version}`,
    [`lib/only-in-${version}.js`]: '',
    'lib/a.js': `of ${version}`,
    'helper.sh': `# ${version}`,
  },
});
const PACKAGES: Readonly<Record<string, Readonly<Record<string, Published>>>> = {
  holder: { '1.0.0': bundling('1.0.0'), '2.0.0': bundling('2.0.0') },
  tool: { '1.0.0': tool('1.0.0'), '2.0.0': tool('2.0.0') },
  same: { '1.0.0': { manifest: {}, files: { 'index.js': 'a', 'lib/a.js': 'a', 'only-a.js': '' } } },
  broken: { '1.0.0': { manifest: { scripts: { install: 'fail' } }, files: {} } },
  large: {
    '1.0.0': {
      manifest: {},
      files: Object.fromEntries(Array.from({ length: 500 }, (_, n) => [`lib/f${n}.js`, `${n}`])),
    },
  },
};

/** The same version of `same`, other bits. */
const OTHER_BITS: Files = { 'index.js': 'b', 'lib/a.js': 'b', 'only-b.js': '' };

class Registry extends RegistryClient {
  constructor(private readonly hasOtherBits = false) {
    super({ baseUrl: '/fake', fetch: async () => new Response('', { status: 599 }) });
  }
  override async getPackument(name: string): Promise<Packument> {
    const versions: Record<string, VersionManifest> = {};
    for (const [version, { manifest }] of Object.entries(PACKAGES[name]!)) {
      const tarball = `https://fake.test/${name}/${version}`;
      const dist = { tarball, integrity: await computeIntegrity(await this.getTarball(tarball)) };
      versions[version] = { name, version, dependencies: {}, ...manifest, dist } as VersionManifest;
    }
    return { name, 'dist-tags': { latest: Object.keys(versions).at(-1)! }, versions };
  }
  override async getTarball(url: string): Promise<Uint8Array> {
    const [name, version] = url.slice('https://fake.test/'.length).split('/') as [string, string];
    const { manifest, files: published } = PACKAGES[name]![version]!;
    const files = name === 'same' && this.hasOtherBits ? OTHER_BITS : published;
    const all = { 'package.json': JSON.stringify({ name, version, ...manifest }), ...files };
    const parts = Object.entries(all).flatMap(([path, text]) => {
      const data = new TextEncoder().encode(text);
      const mode = path === 'helper.sh' ? 0o755 : 0o644;
      return [buildHeader(`package/${path}`, data.length, '0', { mode }), padToBlock(data)];
    });
    return gzip(concat(...parts, TAR_TRAILER));
  }
}

const CHANGES = ['mkdir', 'writeFile', 'rm', 'chmod', 'symlink'] as const;

/** A session over `stored`: rifty has written none of it. */
async function session(stored?: Vfs) {
  const { vfs: store, fsSync } = createMemoryFs();
  const fs = new LinkResolvingFsSync(fsSync);
  const vfs = new LinkResolvingVfs(store, fs);
  await vfs.mkdir(CWD, { recursive: true });
  const copy = async (from: Vfs, dir: string): Promise<void> => {
    for (const { name, isDirectory, isSymbolicLink } of await from.readdir(dir)) {
      const at = `${dir}/${name}`;
      if (isSymbolicLink) await vfs.symlink(await from.readlink(at), at);
      else if (isDirectory) {
        await vfs.mkdir(at);
        await copy(from, at);
      } else {
        await vfs.writeFile(at, await from.readFile(at));
        await vfs.chmod(at, (await from.stat(at)).mode! & 0o777);
      }
    }
  };
  if (stored) await copy(stored, CWD);
  const counts = { changes: 0, readdir: 0 };
  let last = Number.POSITIVE_INFINITY;
  for (const change of CHANGES) {
    const real = vfs[change].bind(vfs) as (...args: unknown[]) => Promise<void>;
    Object.assign(vfs, {
      [change]: async (...args: unknown[]) => {
        if (counts.changes++ >= last) throw new Error('cut off');
        return real(...args);
      },
    });
  }
  const readdir = vfs.readdir.bind(vfs);
  vfs.readdir = (path) => {
    counts.readdir++;
    return readdir(path);
  };
  // Entry by entry, as a process does.
  const remove = async (path: string): Promise<void> => {
    const slash = path.lastIndexOf('/');
    const beside = await readdir(path.slice(0, slash)).catch(() => []);
    const found = beside.find(({ name }) => name === path.slice(slash + 1));
    if (found?.isDirectory && !found.isSymbolicLink)
      for (const { name } of await readdir(path)) await remove(`${path}/${name}`);
    if (found) await vfs.rm(path, { recursive: true });
  };
  const scripts: InstallScriptHost = {
    run: async ({ command }) => ({
      ...{ code: command === 'fail' ? 3 : 0, signal: null, stdout: '', stderr: '' },
    }),
    async rename(from, to) {
      if (counts.changes++ >= last) throw new Error('cut off');
      fs.renameSync(from, to);
    },
    remove,
  };
  /** `cut`: from this change on nothing reaches the disk. */
  const run = async (dependencies: Files, cut = Number.POSITIVE_INFINITY, hasOtherBits = false) => {
    last = Number.POSITIVE_INFINITY;
    const manifest = JSON.stringify({ name: 'app', version: '1.0.0', dependencies });
    await vfs.writeFile(`${CWD}/package.json`, manifest);
    Object.assign(counts, { changes: 0, readdir: 0 });
    last = cut;
    await install({ vfs, cwd: CWD, registry: new Registry(hasOtherBits), scripts });
  };
  const tree = async () => {
    const all: Record<string, string> = {};
    const walk = async (dir: string): Promise<void> => {
      for (const { name, isDirectory, isSymbolicLink } of await readdir(dir)) {
        const at = `${dir}/${name}`;
        // npm killed there leaves what it moved aside too.
        if (/^\.\w+-\w{8}$/.test(name)) continue;
        // Not in the next project: a top-level package no lock names stays (npm-replaced-packages.parity).
        if (name === 'broken') continue;
        if (isSymbolicLink) all[at] = `-> ${await vfs.readlink(at)}`;
        else if (isDirectory) await walk(at);
        else
          all[at] =
            `${((await vfs.stat(at)).mode! & 0o777).toString(8)} ${await vfs.readFileText(at)}`;
      }
    };
    await walk(`${CWD}/node_modules`);
    return all;
  };
  return { vfs, counts, run, tree };
}

const both = (version: string) => ({ holder: version, tool: version });

it.each([
  ['a first install', null, '1.0.0', '1.0.0'],
  ['an update', '1.0.0', '2.0.0', '2.0.0'],
  ['an update taken back', '1.0.0', '2.0.0', '1.0.0'],
])(
  '[fault: torn-state] %s cut off at any change: the next session ends with the files and modes of a clean install',
  async (_, before, during, after) => {
    const clean = await session();
    await clean.run(both(after));
    const expected = await clean.tree();
    let installed: Vfs | undefined;
    if (before !== null) {
      const first = await session();
      await first.run(both(before));
      installed = first.vfs;
    }
    const whole = await session(installed);
    await whole.run(both(during));
    const { changes } = whole.counts;
    expect(changes).toBeGreaterThan(20);
    for (let cut = 0; cut < changes; cut++) {
      const torn = await session(installed);
      await expect(torn.run(both(during), cut)).rejects.toThrow('cut off');
      const next = await session(torn.vfs);
      await next.run(both(after));
      expect(await next.tree(), `${cut}`).toEqual(expected);
    }
  },
  60_000,
);

it('a package of many files is read by the directory, not once for each file', async () => {
  const first = await session();
  await first.run({ large: '1.0.0' });
  const next = await session(first.vfs);
  await next.run({ large: '1.0.0' });
  expect(next.counts.readdir).toBeLessThan(30);
});

it.each(['1.0.0', '2.0.0'])(
  '[fault: torn-state] an update a failed script undoes, cut off at any change: the next session installs %s whole',
  async (after) => {
    const clean = await session();
    await clean.run(both(after));
    const expected = await clean.tree();
    const { vfs: installed, run } = await session();
    await run(both('1.0.0'));
    const update = { ...both('2.0.0'), broken: '1.0.0' };
    const whole = await session(installed);
    await expect(whole.run(update)).rejects.toThrow('command failed');
    const { changes } = whole.counts;
    expect(changes).toBeGreaterThan(40);
    for (let cut = 0; cut < changes; cut++) {
      const torn = await session(installed);
      await expect(torn.run(update, cut)).rejects.toThrow();
      const next = await session(torn.vfs);
      await next.run(both(after));
      expect(await next.tree(), `${cut}`).toEqual(expected);
    }
  },
  60_000,
);

it('[fault: provenance-lie] other bits of the same version, cut off at any change: the next session ends with them alone', async () => {
  const clean = await session();
  await clean.run({ same: '1.0.0' }, undefined, true);
  const expected = await clean.tree();
  const record = `${CWD}/node_modules/.package-lock.json`;
  const { vfs: installed, run } = await session();
  await run({ same: '1.0.0' });
  await installed.writeFile(
    `${CWD}/package-lock.json`,
    await clean.vfs.readFile(`${CWD}/package-lock.json`),
  );
  expect(await installed.readFileText(record)).not.toBe(await clean.vfs.readFileText(record));
  const whole = await session(installed);
  await whole.run({ same: '1.0.0' }, undefined, true);
  expect(await whole.tree()).toEqual(expected);
  for (let cut = 0; cut < whole.counts.changes; cut++) {
    const torn = await session(installed);
    await expect(torn.run({ same: '1.0.0' }, cut, true)).rejects.toThrow('cut off');
    const next = await session(torn.vfs);
    await next.run({ same: '1.0.0' }, undefined, true);
    expect(await next.tree(), `${cut}`).toEqual(expected);
  }
});

it("a link of the user in the place of an executable: the mode of what it leads to is the user's", async () => {
  const { vfs: installed, run } = await session();
  await run({ tool: '1.0.0' });
  await installed.writeFile(`${CWD}/mine.sh`, '# mine');
  await installed.chmod(`${CWD}/mine.sh`, 0o600);
  await installed.rm(`${CWD}/node_modules/tool/helper.sh`);
  await installed.symlink('../../mine.sh', `${CWD}/node_modules/tool/helper.sh`);
  const next = await session(installed);
  await next.run({ tool: '1.0.0' });
  expect((await next.tree())[`${CWD}/node_modules/tool/helper.sh`]).toBe('-> ../../mine.sh');
  expect((await next.vfs.stat(`${CWD}/mine.sh`)).mode! & 0o777).toBe(0o600);
});
