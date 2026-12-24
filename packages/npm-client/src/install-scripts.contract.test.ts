/** Install scripts (ADR-0649) against what npm 11.21.3 does; the same cases over real npm and real
 * processes: `tests/browser-unit/fixtures/npm-fallback/scripts.ts`. */
import { MemoryVfs } from '@riftydev/vfs';
import { describe, expect, it } from 'vitest';
import {
  TAR_TRAILER,
  buildHeader,
  concat,
  gzip,
  padToBlock,
} from './_test-fixtures/tar-builder.ts';
import { InstallScriptError, type InstallScriptHost } from './install-scripts.ts';
import { type InstallOptions, install } from './installer.ts';
import { type Packument, RegistryClient, type VersionManifest } from './registry.ts';

const CWD = '/app';
type Manifest = Partial<VersionManifest> & Record<string, unknown>;
interface Published {
  readonly manifest: Manifest;
  readonly files?: Readonly<Record<string, string>>;
}

class Registry extends RegistryClient {
  constructor(private readonly packages: Readonly<Record<string, Published>>) {
    super({ baseUrl: '/fake', fetch: async () => new Response('', { status: 599 }) });
  }
  override async getPackument(name: string): Promise<Packument> {
    const version = {
      ...{
        name,
        version: '1.0.0',
        dependencies: {},
        dist: { tarball: `https://fake.test/${name}` },
      },
      ...this.packages[name]!.manifest,
    } as VersionManifest;
    const only = version.version;
    return { name, 'dist-tags': { latest: only }, versions: { [only]: version } };
  }
  override async getTarball(url: string): Promise<Uint8Array> {
    const name = url.slice('https://fake.test/'.length);
    const { manifest, files } = this.packages[name]!;
    const all = {
      'package.json': JSON.stringify({ name, version: '1.0.0', ...manifest }),
      'x.js': '',
      ...files,
    };
    const parts = Object.entries(all).flatMap(([path, text]) => {
      const data = new TextEncoder().encode(text);
      return [buildHeader(`package/${path}`, data.length), padToBlock(data)];
    });
    return gzip(concat(...parts, TAR_TRAILER));
  }
}

const packages: Readonly<Record<string, Published>> = {
  outer: {
    manifest: {
      dependencies: { inner: '1.0.0' },
      bin: 'x.js',
      scripts: { preinstall: 'outer pre', install: 'outer in', postinstall: 'outer post' },
    },
  },
  inner: { manifest: { bin: 'x.js', scripts: { postinstall: 'inner post' } } },
  plain: { manifest: { bin: 'x.js' } },
  maybe: {
    manifest: {
      bin: 'x.js',
      dependencies: { needed: '^1.0.0', shared: '1.0.0' },
      scripts: { install: 'fail' },
    },
  },
  needed: { manifest: { bin: 'x.js' } },
  shared: { manifest: { bin: 'x.js' } },
  holder: { manifest: { dependencies: { shared: '1.0.0', maybe: '1.0.0' } } },
  writes: { manifest: { scripts: { postinstall: 'write' } }, files: { 'own.js': 'published' } },
  addon: { manifest: {}, files: { 'binding.gyp': '{}' } },
  prebuilt: { manifest: { gypfile: false }, files: { 'binding.gyp': '{}' } },
  carrier: {
    manifest: { bundleDependencies: ['carried'] },
    files: {
      'node_modules/carried/package.json': JSON.stringify({
        name: 'carried',
        version: '3.0.0',
        scripts: { postinstall: 'carried post' },
      }),
    },
  },
};

async function project(manifest: Record<string, unknown>) {
  const vfs = new MemoryVfs();
  await vfs.mkdir(CWD, { recursive: true });
  const write = (next: Record<string, unknown>) =>
    vfs.writeFile(
      `${CWD}/package.json`,
      JSON.stringify({ name: 'app', version: '1.0.0', ...next }),
    );
  await write(manifest);
  const ran: string[] = [];
  const envs: Record<string, Readonly<Record<string, string>>> = {};
  const host: InstallScriptHost = {
    async run({ event, command, path, env }) {
      const bins = await list(`${CWD}/node_modules/.bin`);
      ran.push(`${path.slice(CWD.length + 14)} ${event} ${bins.length ? 'bins' : 'no bins'}`);
      envs[command] = env;
      if (command === 'write') await vfs.writeFile(`${path}/own.js`, 'written');
      const code = command === 'fail' ? 3 : 0;
      return { code, signal: null, stdout: 'said', stderr: 'complained' };
    },
    async rename(from, to) {
      // MemoryVfs renames nothing: copied and removed.
      const copy = async (at: string, next: string): Promise<void> => {
        if (!(await vfs.stat(at)).isDirectory) return vfs.writeFile(next, await vfs.readFile(at));
        await vfs.mkdir(next, { recursive: true });
        for (const { name } of await vfs.readdir(at))
          await copy(`${at}/${name}`, `${next}/${name}`);
      };
      await copy(from, to);
      await vfs.rm(from, { recursive: true });
    },
    remove: (path) => vfs.rm(path, { recursive: true, force: true }),
  };
  const list = async (path: string) =>
    (await vfs.exists(path)) ? (await vfs.readdir(path)).map(({ name }) => name).sort() : [];
  const run = (options: Partial<InstallOptions> = {}) =>
    install({ vfs, cwd: CWD, registry: new Registry(packages), scripts: host, ...options });
  const files = async (): Promise<Record<string, string>> => {
    const all: Record<string, string> = {};
    const walk = async (dir: string): Promise<void> => {
      for (const { name, isDirectory } of await vfs.readdir(dir))
        if (isDirectory) await walk(`${dir}/${name}`);
        else all[`${dir}/${name}`] = await vfs.readFileText(`${dir}/${name}`);
    };
    await walk(CWD);
    return all;
  };
  return { vfs, ran, envs, host, run, write, list, files };
}

describe('install scripts of packages', () => {
  it('run by depth and path: preinstall of all, bins, install of all, postinstall of all', async () => {
    const p = await project({ dependencies: { outer: '1.0.0' } });
    const { installScripts } = await p.run();
    expect(p.ran).toEqual([
      'outer preinstall no bins',
      'outer install bins',
      'inner postinstall bins',
      'outer postinstall bins',
    ]);
    expect(installScripts?.map(({ name }) => name)).toEqual(['inner', 'outer']);
  });

  it('tell each its place in the tree; a bundled one has neither tarball nor integrity', async () => {
    const p = await project({
      devDependencies: { inner: '1.0.0' },
      optionalDependencies: { carrier: '1.0.0' },
    });
    await p.run();
    expect(p.ran).toEqual([
      'inner postinstall bins',
      'carrier/node_modules/carried postinstall bins',
    ]);
    expect(p.envs['inner post']).toMatchObject({
      npm_package_resolved: 'https://fake.test/inner',
      npm_package_dev: '1',
      npm_package_optional: '',
      npm_package_dev_optional: '',
    });
    expect(p.envs['carried post']).toMatchObject({
      npm_package_resolved: 'null',
      npm_package_integrity: 'null',
      npm_package_optional: '1',
      npm_package_dev: '',
    });
  });

  it('do not run again for an unchanged package, whose files stay as they left them', async () => {
    const p = await project({ dependencies: { writes: '1.0.0' } });
    await p.run();
    for (const options of [{}, { ignoreScripts: true }, {}]) await p.run(options);
    await p.write({ dependencies: { writes: '1.0.0', plain: '1.0.0' } });
    await p.run();
    expect(p.ran).toHaveLength(1);
    expect((await p.files())[`${CWD}/node_modules/writes/own.js`]).toBe('written');
  });

  it('run for a package that is no longer there, or whose install was interrupted', async () => {
    const p = await project({ dependencies: { writes: '1.0.0' } });
    await p.run();
    await p.vfs.rm(`${CWD}/node_modules/writes`, { recursive: true });
    await p.run();
    expect(p.ran).toHaveLength(2);
    await p.vfs.rm(`${CWD}/node_modules/.package-lock.json`);
    await p.run();
    expect(p.ran).toHaveLength(3);
  });

  it('and the tree end as they should when the install before was cut off at any write', async () => {
    const needed = { manifest: { version: '1.1.0', bin: 'x.js' }, files: { 'new.js': '' } };
    const registry = new Registry({ ...packages, needed });
    /** Installed once, then changed; `cut`: from this write on nothing reaches the disk. */
    const updated = async (cut = Number.POSITIVE_INFINITY) => {
      const p = await project({ dependencies: { needed: '1.0.0', plain: '1.0.0' } });
      await p.run();
      await p.write({ dependencies: { needed: '1.1.0', carrier: '1.0.0', outer: '1.0.0' } });
      let [writes, last] = [0, cut];
      for (const change of ['mkdir', 'writeFile', 'rm'] as const) {
        const real = p.vfs[change].bind(p.vfs) as (...args: unknown[]) => Promise<void>;
        Object.assign(p.vfs, {
          [change]: async (...args: unknown[]) => {
            if (writes++ >= last) throw new Error('cut off');
            return real(...args);
          },
        });
      }
      const outcome = await p.run({ registry }).then(() => 'installed', String);
      const made = writes;
      if (cut < made) {
        expect(outcome).toContain('cut off');
        last = Number.POSITIVE_INFINITY;
        await p.run({ registry });
      }
      // npm killed at the same place leaves what it moved aside too: `.name-hash`.
      const files = Object.entries(await p.files()).filter(
        ([path]) => !/node_modules\/\.\w+-\w{8}\//.test(path),
      );
      return { files: Object.fromEntries(files), made };
    };
    const { files, made } = await updated();
    expect(Object.keys(files)).toContain(
      `${CWD}/node_modules/carrier/node_modules/carried/package.json`,
    );
    expect(made).toBeGreaterThan(20);
    for (let cut = 0; cut < made; cut++)
      expect((await updated(cut)).files, `${cut}`).toEqual(files);
  }, 60_000);

  it.each(['{}', '{"packages":{"node_modules/plain":{"resolved":false}}}', '{', 'null'])(
    'run again over a damaged record of the tree, which is written anew: %s',
    async (damaged) => {
      const p = await project({ dependencies: { writes: '1.0.0', plain: '1.0.0' } });
      await p.run();
      const before = await p.files();
      await p.vfs.writeFile(`${CWD}/node_modules/.package-lock.json`, damaged);
      await p.run();
      expect(p.ran).toHaveLength(2);
      expect(await p.files()).toEqual(before);
    },
  );

  it('of a required package fail the install, which leaves everything as it was', async () => {
    const p = await project({ dependencies: { writes: '1.0.0', needed: '1.0.0' } });
    await p.run();
    const before = await p.files();
    // `needed` is replaced, `maybe` and `shared` come.
    const needed = { manifest: { version: '1.1.0', bin: 'x.js' }, files: { 'new.js': '' } };
    const next = { ...packages, needed };
    await p.write({ dependencies: { writes: '1.0.0', needed: '1.1.0', maybe: '1.0.0' } });
    const failed = await p.run({ registry: new Registry(next) }).catch((error) => error);
    expect(failed).toBeInstanceOf(InstallScriptError);
    expect(failed).toMatchObject({
      script: { command: 'fail', path: `${CWD}/node_modules/maybe` },
      exit: { code: 3, stdout: 'said', stderr: 'complained' },
    });
    const { [`${CWD}/package.json`]: _now, ...after } = await p.files();
    const { [`${CWD}/package.json`]: _then, ...expected } = before;
    expect(after).toEqual(expected);
  });

  it('of the first install leave no node_modules and no lock when they fail', async () => {
    const p = await project({ dependencies: { maybe: '1.0.0' } });
    await expect(p.run()).rejects.toBeInstanceOf(InstallScriptError);
    expect(await p.list(CWD)).toEqual(['package.json']);
  });

  it('of an optional package remove it with what only it needs; the lock keeps them', async () => {
    const p = await project({
      dependencies: { shared: '1.0.0' },
      optionalDependencies: { holder: '1.0.0' },
    });
    const { packages: installed } = await p.run();
    expect(installed.map(({ name }) => name)).toEqual(['shared']);
    expect(await p.list(`${CWD}/node_modules`)).toEqual(['.bin', '.package-lock.json', 'shared']);
    expect(await p.list(`${CWD}/node_modules/.bin`)).toEqual(['shared']);
    const lock = JSON.parse(await p.vfs.readFileText(`${CWD}/package-lock.json`));
    expect(Object.keys(lock.packages).sort()).toEqual(
      ['', 'holder', 'maybe', 'needed', 'shared'].map((name) => name && `node_modules/${name}`),
    );
  });

  it('are node-gyp’s for a binding.gyp without one, unless `gypfile` is false', async () => {
    const p = await project({ dependencies: { addon: '1.0.0', prebuilt: '1.0.0' } });
    await p.run();
    expect(Object.keys(p.envs)).toEqual(['node-gyp rebuild']);
  });

  it('do not run with `ignoreScripts` or for a package the host denies', async () => {
    const p = await project({ dependencies: { outer: '1.0.0' } });
    await p.run({ ignoreScripts: true });
    await p.vfs.rm(`${CWD}/node_modules`, { recursive: true });
    await p.run({ scripts: { ...p.host, denies: ({ name }) => name === 'outer' } });
    expect(p.ran).toEqual(['inner postinstall bins']);
  });

  it('are refused by name, from a lock too, where nobody runs them', async () => {
    const p = await project({ dependencies: { inner: '1.0.0' } });
    await expect(p.run({ scripts: undefined })).rejects.toThrow('npm-client.lifecycle.postinstall');
    await p.run({ ignoreScripts: true });
    await expect(p.run({ scripts: undefined })).rejects.toThrow('npm-client.lifecycle.install');
  });
});
