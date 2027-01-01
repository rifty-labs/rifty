import { MemoryVfs } from '@riftydev/vfs';
/** Install scripts (ADR-0649) against what npm 11.21.3 does; the same cases over real npm and real
 * processes: `tests/browser-unit/fixtures/npm-fallback/scripts.ts`. */
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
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
  patcher: { manifest: { scripts: { postinstall: 'patch' } } },
  fixture: {
    manifest: {},
    files: {
      'test/node_modules/sample/package.json': JSON.stringify({
        ...{ name: 'sample', version: '1.0.0', scripts: { postinstall: 'sample post' } },
      }),
      'node_modules/stray/package.json': JSON.stringify({
        ...{ name: 'stray', version: '1.0.0', scripts: { postinstall: 'stray post' } },
      }),
    },
  },
  crate: {
    manifest: { bundleDependencies: ['carried'], scripts: { install: 'fail' } },
    files: {
      'node_modules/carried/package.json': JSON.stringify({
        ...{ name: 'carried', version: '3.0.0', scripts: { postinstall: 'carried post' } },
      }),
    },
  },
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
  // What its bundled package needs lies beside it, as `npm pack` leaves it.
  pair: {
    manifest: { bundleDependencies: ['lead'] },
    files: {
      'node_modules/lead/package.json': JSON.stringify({
        ...{ name: 'lead', version: '1.0.0', dependencies: { mate: '1.0.0' } },
      }),
      'node_modules/mate/package.json': JSON.stringify({
        ...{ name: 'mate', version: '1.0.0', scripts: { install: 'mate in' } },
      }),
    },
  },
  // One it names has an empty command, one it does not name a real one: npm runs neither.
  quiet: {
    manifest: { bundleDependencies: ['hushed'] },
    files: {
      'node_modules/hushed/package.json': JSON.stringify({
        ...{ name: 'hushed', version: '1.0.0', scripts: { install: '', prepare: 'hushed made' } },
      }),
      'node_modules/loose/package.json': JSON.stringify({
        ...{ name: 'loose', version: '1.0.0', scripts: { postinstall: 'loose post' } },
      }),
    },
  },
  hushed: { manifest: { scripts: { install: '' } } },
  // Its bundled package has one of its own below it.
  nester: {
    manifest: { bundleDependencies: ['mid'] },
    files: {
      'node_modules/mid/package.json': JSON.stringify({ name: 'mid', version: '1.0.0' }),
      'node_modules/mid/node_modules/deep/package.json': JSON.stringify({
        ...{ name: 'deep', version: '2.0.0', scripts: { preinstall: 'deep pre' } },
      }),
    },
  },
};

async function project(manifest: Record<string, unknown>) {
  const { vfs: store, fsSync } = createMemoryFs();
  const links = new LinkResolvingFsSync(fsSync);
  const vfs = new LinkResolvingVfs(store, links);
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
      // What npm moves aside stays beside them, as `.tool-<hash>`.
      const bins = (await list(`${CWD}/node_modules/.bin`)).filter((name) => name[0] !== '.');
      ran.push(`${path.slice(CWD.length + 14)} ${event} ${bins.length ? 'bins' : 'no bins'}`);
      envs[command] = env;
      if (command === 'write') await vfs.writeFile(`${path}/own.js`, 'written');
      if (command === 'patch') await vfs.writeFile(`${path}/../plain/x.js`, 'patched');
      const code = command === 'fail' ? 3 : 0;
      return { code, signal: null, stdout: 'said', stderr: 'complained' };
    },
    async rename(from, to) {
      // MemoryVfs renames nothing: copied and removed.
      const copy = async (at: string, next: string): Promise<void> => {
        if (links.lstatSync(at).isSymbolicLink)
          return links.symlinkSync(links.readlinkSync(at), next);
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
  const files = async () => {
    const all: Record<string, string | { link: string }> = {};
    const walk = async (dir: string): Promise<void> => {
      for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(dir))
        if (isDirectory) await walk(`${dir}/${name}`);
        else if (isSymbolicLink)
          all[`${dir}/${name}`] = { link: await vfs.readlink(`${dir}/${name}`) };
        else all[`${dir}/${name}`] = await vfs.readFileText(`${dir}/${name}`);
    };
    await walk(CWD);
    return all;
  };
  const link = (target: string, path: string) => links.symlinkSync(target, `${CWD}/${path}`);
  const linked = (path: string) => links.readlinkSync(`${CWD}/${path}`);
  return { vfs, ran, envs, host, run, write, list, files, link, linked };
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
    // Nobody asks for it: of every kind, as npm (npm-ci.parity.test.ts).
    expect(p.envs['carried post']).toMatchObject({
      npm_package_resolved: 'null',
      npm_package_integrity: 'null',
      npm_package_optional: '1',
      npm_package_dev: '1',
      npm_package_peer: '1',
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

  it('may change another package: it stays so as long as npm has no reason to place it anew', async () => {
    const p = await project({ dependencies: { patcher: '1.0.0', plain: '1.0.0' } });
    const plain = async () => (await p.files())[`${CWD}/node_modules/plain/x.js`];
    await p.run();
    await p.run();
    await p.write({ dependencies: { patcher: '1.0.0', plain: '1.0.0', inner: '1.0.0' } });
    await p.run();
    expect(await plain()).toBe('patched');
    expect(p.ran.filter((ran) => ran.startsWith('patcher'))).toHaveLength(1);
    // npm: a package whose command is gone is placed anew.
    await p.vfs.rm(`${CWD}/node_modules/.bin/plain`);
    await p.run();
    expect(await plain()).toBe('');
    expect(await p.list(`${CWD}/node_modules/.bin`)).toEqual(['inner', 'plain']);
    await p.vfs.rm(`${CWD}/node_modules/plain/x.js`);
    await p.run();
    expect(await plain()).toBe('');
  });

  // npm 11.21.3: `binsExist` follows the link.
  it.each([
    ['../gone', ''],
    ['../inner/x.js', 'patched'],
    [`${CWD}/node_modules/inner/x.js`, 'patched'],
  ])('a command linked to %s: its package is placed anew if nothing is there', async (to, text) => {
    const p = await project({ dependencies: { plain: '1.0.0', inner: '1.0.0' } });
    await p.run();
    await p.vfs.writeFile(`${CWD}/node_modules/plain/x.js`, 'patched');
    await p.vfs.rm(`${CWD}/node_modules/.bin/plain`);
    await p.vfs.symlink(to, `${CWD}/node_modules/.bin/plain`);
    await p.run();
    expect(await p.vfs.readFileText(`${CWD}/node_modules/plain/x.js`)).toBe(text);
  });

  it('run for a package placed anew where a link stands, which goes; its target stays', async () => {
    const p = await project({ dependencies: { '@s/scoped': '1.0.0', writes: '1.0.0' } });
    const registry = new Registry({ ...packages, '@s/scoped': { manifest: {} } });
    await p.run({ registry });
    for (const [name, moved] of [
      ['writes', 'linked'],
      ['@s', 'linked-scope'],
    ] as const) {
      await p.host.rename(`${CWD}/node_modules/${name}`, `${CWD}/${moved}`);
      p.link(`../${moved}`, `node_modules/${name}`);
    }
    await p.run({ registry });
    expect(p.ran).toHaveLength(2);
    expect(await p.list(`${CWD}/node_modules`)).toEqual(['.package-lock.json', '@s', 'writes']);
    const files = await p.files();
    for (const dir of ['node_modules', 'linked'])
      expect(files[`${CWD}/${dir}/writes/own.js`.replace('linked/writes', 'linked')]).toBe(
        'written',
      );
    for (const dir of ['node_modules/@s', 'linked-scope'])
      expect(files).toHaveProperty([`${CWD}/${dir}/scoped/package.json`]);
  });

  it('of a new version do not see the commands of the one it replaces', async () => {
    const p = await project({ dependencies: { tool: '1.0.0' } });
    const tool = (version: string, scripts = {}) =>
      new Registry({
        ...packages,
        tool: {
          manifest: { version, bin: { [`tool${version[0]}`]: 'x.js', tool: 'x.js' }, scripts },
        },
      });
    await p.run({ registry: tool('1.0.0') });
    const before = await p.files();
    await p.write({ dependencies: { tool: '2.0.0' } });
    const failed = p.run({ registry: tool('2.0.0', { preinstall: 'pre', install: 'fail' }) });
    await expect(failed).rejects.toBeInstanceOf(InstallScriptError);
    expect(p.ran).toEqual(['tool preinstall no bins', 'tool install bins']);
    const { [`${CWD}/package.json`]: _now, ...after } = await p.files();
    const { [`${CWD}/package.json`]: _then, ...expected } = before;
    expect(after).toEqual(expected);
  });

  it('that fail bring back a package together with the commands inside it', async () => {
    const p = await project({ dependencies: { tool: '2.0.0', container: '1.0.0' } });
    const versions = (container: Manifest) => {
      const registry = new Registry({
        ...packages,
        ...{ container: { manifest: container }, tool: { manifest: { bin: 'x.js' } } },
        tool2: { manifest: { name: 'tool', version: '2.0.0', bin: 'x.js' } },
      });
      registry.getPackument = async (name) => {
        const of = (version: string): VersionManifest =>
          ({
            ...{ name, version, dependencies: {} },
            // For npm one address is one package.
            dist: {
              tarball: `https://fake.test/${name === 'tool' && version > '2' ? 'tool2' : name}`,
            },
            ...(name === 'tool' ? { bin: 'x.js' } : container),
          }) as VersionManifest;
        const all = name === 'tool' ? ['1.0.0', '2.0.0'] : [container.version!];
        return {
          name,
          'dist-tags': { latest: all.at(-1)! },
          versions: Object.fromEntries(all.map((version) => [version, of(version)])),
        };
      };
      return registry;
    };
    await p.run({ registry: versions({ version: '1.0.0', dependencies: { tool: '1.0.0' } }) });
    const before = await p.files();
    expect(before).toHaveProperty([`${CWD}/node_modules/container/node_modules/.bin/tool`]);
    await p.write({ dependencies: { tool: '2.0.0', container: '2.0.0' } });
    const next = versions({ version: '2.0.0', scripts: { install: 'fail' } });
    await expect(p.run({ registry: next })).rejects.toBeInstanceOf(InstallScriptError);
    const { [`${CWD}/package.json`]: _now, ...after } = await p.files();
    const { [`${CWD}/package.json`]: _then, ...expected } = before;
    expect(after).toEqual(expected);
  });

  it('of a package that takes over a command do not see the one of its old owner', async () => {
    const p = await project({ dependencies: { old: '1.0.0' } });
    const old = (manifest: Manifest) =>
      new Registry({
        ...packages,
        old: { manifest },
        replacing: { manifest: { bin: { tool: 'x.js' }, scripts: { preinstall: 'pre' } } },
      });
    await p.run({ registry: old({ bin: { tool: 'x.js' } }) });
    await p.write({ dependencies: { old: '2.0.0' } });
    await p.run({ registry: old({ version: '2.0.0', dependencies: { replacing: '1.0.0' } }) });
    expect(p.ran).toEqual(['replacing preinstall no bins']);
  });

  it('that fail leave as it was a package placed anew for its missing command', async () => {
    const p = await project({ dependencies: { patcher: '1.0.0', plain: '1.0.0' } });
    await p.run();
    await p.vfs.rm(`${CWD}/node_modules/.bin/plain`);
    const before = await p.files();
    await p.write({ dependencies: { patcher: '1.0.0', plain: '1.0.0', maybe: '1.0.0' } });
    await expect(p.run()).rejects.toBeInstanceOf(InstallScriptError);
    const { [`${CWD}/package.json`]: _now, ...after } = await p.files();
    const { [`${CWD}/package.json`]: _then, ...expected } = before;
    expect(expected[`${CWD}/node_modules/plain/x.js`]).toBe('patched');
    expect(after).toEqual(expected);
  });

  it('leave a record another session believes only of a tree storage has whole', async () => {
    const p = await project({ dependencies: { patcher: '1.0.0', plain: '1.0.0' } });
    await p.run();
    for (const [keptTree, x, ran] of [
      [true, 'patched', 1],
      [false, '', 2],
    ] as const) {
      const vfs = new MemoryVfs();
      for (const [path, text] of Object.entries(await p.files())) {
        await vfs.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true });
        if (typeof text === 'string') await vfs.writeFile(path, text);
        else await vfs.symlink(text.link, path);
      }
      await p.run({ vfs, keptTree });
      expect(await vfs.readFileText(`${CWD}/node_modules/plain/x.js`)).toBe(x);
      expect(p.ran).toHaveLength(ran);
    }
  });

  it('are those of the packages npm knows: not of one a tarball merely has inside', async () => {
    const p = await project({ dependencies: { fixture: '1.0.0' } });
    await p.run();
    expect(p.ran).toEqual([]);
  });

  it('of a bundled package do not run once its optional owner failed', async () => {
    const p = await project({ optionalDependencies: { crate: '1.0.0' } });
    await p.run();
    expect(p.ran).toEqual(['crate install no bins']);
    expect(await p.list(`${CWD}/node_modules`)).toEqual(['.package-lock.json']);
  });

  it('of an optional package leave its old version when a required one fails after it', async () => {
    const p = await project({ optionalDependencies: { maybe: '1.0.0' } });
    await p.run({ ignoreScripts: true });
    const before = await p.files();
    await p.vfs.rm(`${CWD}/node_modules/.package-lock.json`);
    await p.write({ dependencies: { zlast: '1.0.0' }, optionalDependencies: { maybe: '1.0.0' } });
    const zlast = { manifest: { scripts: { postinstall: 'fail' } } };
    const failed = p.run({ registry: new Registry({ ...packages, zlast }) });
    await expect(failed).rejects.toBeInstanceOf(InstallScriptError);
    expect(p.ran).toEqual(['maybe install bins', 'zlast postinstall bins']);
    const { [`${CWD}/node_modules/.package-lock.json`]: _record, ...tree } = before;
    const { [`${CWD}/package.json`]: _now, ...after } = await p.files();
    const { [`${CWD}/package.json`]: _then, ...expected } = tree;
    expect(after).toEqual(expected);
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
      for (const change of ['mkdir', 'writeFile', 'rm', 'symlink'] as const) {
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
        ([path]) => !/node_modules\/(?:\.bin\/)?\.\w+-\w{8}(?:\/|$)/.test(path),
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

  it('of an install cancelled just before its lock leave everything as it was', async () => {
    const p = await project({ dependencies: { writes: '1.0.0', needed: '1.0.0' } });
    await p.run();
    const before = await p.files();
    const needed = { manifest: { version: '1.1.0', bin: 'x.js' }, files: { 'new.js': '' } };
    await p.write({ dependencies: { writes: '1.0.0', needed: '1.1.0', outer: '1.0.0' } });
    const cancel = new AbortController();
    const cancelled = await p
      .run({
        registry: new Registry({ ...packages, needed }),
        signal: cancel.signal,
        beforeLock: async () => cancel.abort(new Error('^C')),
      })
      .catch((error) => error);
    expect(String(cancelled)).toContain('^C');
    const { [`${CWD}/package.json`]: _now, ...after } = await p.files();
    const { [`${CWD}/package.json`]: _then, ...expected } = before;
    expect(after).toEqual(expected);
  });

  it('that fail bring back a link to nothing where a package or a command goes', async () => {
    const p = await project({ dependencies: { crate: '1.0.0', plain: '1.0.0' } });
    await p.vfs.mkdir(`${CWD}/node_modules/.bin`, { recursive: true });
    p.link('../gone', 'node_modules/plain');
    p.link('../gone/x.js', 'node_modules/.bin/plain');
    await expect(p.run()).rejects.toBeInstanceOf(InstallScriptError);
    expect(p.linked('node_modules/plain')).toBe('../gone');
    expect(p.linked('node_modules/.bin/plain')).toBe('../gone/x.js');
    expect(await p.list(`${CWD}/node_modules`)).toEqual(['.bin', 'plain']);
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

  it('of a bundled package are refused by name too; its optional owner is left out', async () => {
    const p = await project({ dependencies: { carrier: '1.0.0' } });
    // Of the tarball's own package.json: nobody asks for it, so the lock is read without it.
    const named =
      'lifecycle.postinstall (carried@3.0.0, bundled in carrier@1.0.0, has an install script';
    await expect(p.run({ scripts: undefined })).rejects.toThrow(named);
    expect(await p.list(CWD)).toEqual(['package.json']);
    await p.run({ ignoreScripts: true });
    await expect(p.run({ scripts: undefined })).rejects.toThrow(named);
    const nested = await project({ dependencies: { nester: '1.0.0' } });
    await expect(nested.run({ scripts: undefined })).rejects.toThrow(
      'lifecycle.preinstall (deep@2.0.0, bundled in nester@1.0.0, has an install script',
    );
    await nested.run();
    expect(nested.ran).toEqual(['nester/node_modules/mid/node_modules/deep preinstall no bins']);
    const beside = await project({ dependencies: { pair: '1.0.0' } });
    await expect(beside.run({ scripts: undefined })).rejects.toThrow(
      'lifecycle.install (mate@1.0.0, bundled in pair@1.0.0, has an install script',
    );
    const maybe = await project({ optionalDependencies: { carrier: '1.0.0' } });
    await maybe.run({ scripts: undefined });
    expect(await maybe.list(`${CWD}/node_modules`)).toEqual([]);
  });

  it('of a bundled package are refused where the project bundles its owner too', async () => {
    const p = await project({
      ...{ dependencies: { carrier: '1.0.0' }, bundleDependencies: ['carrier'] },
    });
    await expect(p.run({ scripts: undefined })).rejects.toThrow(
      'lifecycle.postinstall (carried@3.0.0, bundled in carrier@1.0.0, has an install script',
    );
    expect(await p.list(CWD)).toEqual(['package.json']);
    await p.run();
    expect(p.ran).toEqual(['carrier/node_modules/carried postinstall no bins']);
  });

  it.each([{}, { bundleDependencies: ['quiet'] }])(
    'that npm does not run are no reason to refuse: an empty one, one of a package nobody names %o',
    async (bundles) => {
      const p = await project({ dependencies: { quiet: '1.0.0', hushed: '1.0.0' }, ...bundles });
      await p.run({ scripts: undefined });
      expect(await p.list(`${CWD}/node_modules`)).toEqual(['hushed', 'quiet']);
    },
  );
});
