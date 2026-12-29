/**
 * Whatever an install, `ci` or uninstall does over a random project, what is the user's stays byte for
 * byte: all outside the project's `node_modules`, and what links lead to. Below a directory of the
 * user's a package of the registry's can come, go or change its version, but the one that stays keeps
 * every edit, but for `ci`; beside the project, and behind a link of the user's, none goes. No refusal
 * to remove is ever met; one of a link below a directory changes nothing at all. After an install every
 * package of the lock is there, after `ci`, which empties the `node_modules` of members too, every one
 * somebody needs: an install without a lock keeps
 * the others in it, and `ci` does not place them, as npm.
 */
import { LinkResolvingFsSync, LinkResolvingVfs, createMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { makePackageTarball } from './_test-fixtures/tar-builder.ts';
import { type InstallOptions, install } from './installer.ts';
import type { Lockfile, LockfileEntry } from './linker.ts';
import { pinnedEntryForParent } from './lockfile-lookup.ts';
import type { PackageRegistry, Packument } from './registry.ts';
import { computeIntegrity } from './tarball-integrity.ts';

const PUBLISHED: Readonly<Record<string, Readonly<Record<string, Record<string, string>>>>> = {
  leaf: { '1.0.0': {}, '2.0.0': {} },
  tool: { '1.0.0': { leaf: '1.0.0' }, '2.0.0': { leaf: '2.0.0' } },
  // npm closes this one with a link.
  ca: { '1.0.0': { cb: '1.0.0' }, '2.0.0': { cb: '2.0.0' } },
  cb: { '1.0.0': { ca: '2.0.0' }, '2.0.0': { ca: '1.0.0' } },
};
const registry: PackageRegistry = {
  async getPackument(name) {
    const versions: Packument['versions'] = {};
    for (const [version, dependencies] of Object.entries(PUBLISHED[name] ?? {})) {
      const integrity = await computeIntegrity(await makePackageTarball(name, version));
      const dist = { tarball: `https://registry.test/${name}/${version}`, integrity };
      versions[version] = { name, version, dependencies, dist };
    }
    return { name, 'dist-tags': { latest: Object.keys(versions).at(-1)! }, versions };
  },
  async getTarball(url) {
    const [, name, version] = /test\/(.+)\/(.+)$/.exec(url)!;
    return makePackageTarball(name!, version!);
  },
};

const random = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** Directories of the user's: in the project, below somebody's `node_modules`, beside and above it. */
const DIRECTORIES = [
  'app/libs/a',
  'app/libs/b',
  'app/vendor/node_modules/a',
  'app/node_modules/_leaf@1.0.0@leaf',
  'app/node_modules/.pnpm/leaf@1.0.0/node_modules/leaf',
  'app/libs/a/node_modules/own',
  'lib',
  'real/a',
];

function needed(packages: Lockfile['packages']): ReadonlySet<string> {
  const reached = new Set(['']);
  for (const from of reached) {
    const { link, resolved, dependencies } = packages[from] ?? {};
    if (link && resolved) reached.add(resolved);
    for (const name of Object.keys(dependencies ?? {})) {
      const to = pinnedEntryForParent({ packages }, name, from);
      if (to) reached.add(to.installPath);
    }
  }
  return reached;
}

async function run(seed: number): Promise<void> {
  const next = random(seed);
  const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
  const { vfs: store, fsSync } = createMemoryFs();
  const vfs = new LinkResolvingVfs(store, new LinkResolvingFsSync(fsSync));
  const write = async (path: string, text: string) => {
    await vfs.mkdir(`/w/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
    await vfs.writeFile(`/w/${path}`, text);
  };
  const history: string[] = [];
  const requests = () => {
    const wanted: Record<string, string> = {};
    for (const name of Object.keys(PUBLISHED))
      if (next() < 0.35) wanted[name] = pick(Object.keys(PUBLISHED[name]!));
    return wanted;
  };
  const scripted = () =>
    next() < 0.35 ? { scripts: { prepare: pick(['fails', 'works', 'works']) } } : {};
  await write(
    'package.json',
    JSON.stringify({ name: 'above', version: '1.0.0', dependencies: requests() }),
  );
  for (const dir of DIRECTORIES) {
    if (next() < 0.25) continue;
    const name = pick(['a', 'b', 'leaf']);
    const manifest = { name, version: '1.0.0', dependencies: requests(), ...scripted() };
    await write(`${dir}/package.json`, JSON.stringify(manifest));
    await write(`${dir}/src.js`, `// ${dir}\n`);
    if (next() < 0.3) await write(`${dir}/node_modules/mine/note.txt`, dir);
    if (next() < 0.2) await write(`${dir}/node_modules/.cache/x`, dir);
    if (next() < 0.08) {
      await vfs.rm(`/w/${dir}/node_modules`, { recursive: true, force: true });
      await write(`elsewhere/${dir}/kept.txt`, dir);
      await vfs.symlink(`/w/elsewhere/${dir}`, `/w/${dir}/node_modules`);
    } else if (next() < 0.1) {
      await write(`${dir}/node_modules/.pnpm/leaf/index.js`, dir);
      await vfs.symlink('.pnpm/leaf', `/w/${dir}/node_modules/leaf`);
    } else if (next() < 0.4) {
      const version = pick(['1.0.0', '2.0.0']);
      await write(
        `${dir}/node_modules/leaf/package.json`,
        JSON.stringify({ name: 'leaf', version }),
      );
      await write(`${dir}/node_modules/leaf/index.js`, `// edited in ${dir}\n`);
    }
  }
  // Links of the user's or of another installer: inside, outside, to each other, to nothing.
  if (next() < 0.1) {
    await vfs.rm('/w/app/node_modules', { recursive: true, force: true });
    await write('shared/kept.txt', 'x');
    await vfs.symlink('../shared', '/w/app/node_modules');
  } else await vfs.mkdir('/w/app/node_modules', { recursive: true });
  const link = (text: string, path: string) => vfs.symlink(text, `/w/${path}`).catch(() => {}); // something is there
  if (next() < 0.3) await link('../../real/a', 'app/libs/r');
  if (next() < 0.5) await link('_leaf@1.0.0@leaf', 'app/node_modules/leaf');
  if (next() < 0.3) await link('.pnpm/leaf@1.0.0/node_modules/leaf', 'app/node_modules/leaf');
  if (next() < 0.3) await link('../vendor/node_modules/a', 'app/node_modules/a');
  if (next() < 0.2) await link('leaf', 'app/node_modules/other');
  if (next() < 0.2) await link('../../lib', 'app/node_modules/b');
  if (next() < 0.1) await link('nothing', 'app/node_modules/tool');

  let members: readonly string[] = [];
  /** npm lists a package it finds in a member, and takes it with the next install. */
  let isFoundTaken = false;
  const project = async () => {
    const dependencies = requests();
    for (const name of ['a', 'b', 'other'])
      if (next() < 0.45)
        dependencies[name] = pick([
          ...['file:libs/a', 'file:libs/b', 'file:libs/r', 'file:vendor/node_modules/a'],
          ...['file:../lib', 'file:../real/a', 'file:..', 'npm:leaf@1.0.0'],
        ]);
    const workspaces = next() < 0.3 ? pick([['libs/*'], ['libs/a'], ['libs/**', '!libs/b']]) : [];
    if (workspaces.length > 0) for (const name of ['a', 'b', 'leaf']) delete dependencies[name];
    members =
      workspaces.length === 0
        ? []
        : ['a', 'b', 'r'].filter((name) =>
            workspaces[1] ? name !== 'b' : workspaces[0] === 'libs/*' || name === 'a',
          );
    isFoundTaken ||= members.length > 0;
    history.push(JSON.stringify({ dependencies, workspaces }));
    await write(
      'app/package.json',
      JSON.stringify({ name: 'app', version: '1.0.0', dependencies, workspaces }),
    );
  };

  /** `ci` takes the project's `node_modules` whole, its members' and npm's too. */
  const isTheirs = (path: string, wiped: boolean) =>
    !/^app\/(package|package-lock)\.json$/.test(path) &&
    !/^app\/node_modules\/(a|b|other)(\/|$)/.test(path) &&
    !/(^|\/)node_modules\/(?:\.bin|\.package-lock\.json|leaf|tool|ca|cb)(\/|$)/.test(
      path.replace(/^app\/node_modules\/\.pnpm\/leaf@1\.0\.0\/node_modules\/leaf/, 'store'),
    ) &&
    !(wiped && path.startsWith('app/node_modules/')) &&
    !(isFoundTaken && path.startsWith('app/libs/a/node_modules/own/')) &&
    !(
      wiped &&
      members.some((name) =>
        path.startsWith(`${name === 'r' ? 'real/a' : `app/libs/${name}`}/node_modules/`),
      )
    );
  const snapshot = async (wiped: boolean) => {
    const found: Record<string, string> = {};
    const walk = async (dir: string): Promise<void> => {
      for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(`/w/${dir}`)) {
        const at = dir === '' ? name : `${dir}/${name}`;
        if (!isTheirs(at, wiped)) continue;
        // A link in the project's `node_modules` is the installer's to change; its target is not.
        if (isSymbolicLink) {
          if (!/^app\/node_modules(\/|$)/.test(at)) found[at] = await vfs.readlink(`/w/${at}`);
        } else if (isDirectory) await walk(at);
        else found[at] = await vfs.readFileText(`/w/${at}`);
      }
    };
    await walk('');
    return found;
  };

  const everything = async () => {
    const found: Record<string, string> = {};
    const walk = async (dir: string): Promise<void> => {
      for (const { name, isDirectory, isSymbolicLink } of await vfs.readdir(dir)) {
        const at = `${dir}/${name}`;
        if (isSymbolicLink) found[at] = `-> ${await vfs.readlink(at)}`;
        else if (isDirectory) await walk(at);
        else found[at] = await vfs.readFileText(at);
      }
    };
    await walk('/w');
    return found;
  };
  /** Edited copies of a package: the version and the text of each. */
  const copies = async () => {
    const found: Record<string, readonly [version: string, text: string]> = {};
    for (const dir of DIRECTORIES) {
      if (dir.startsWith('app/node_modules/')) continue;
      const at = `/w/${dir}/node_modules/leaf`;
      if (!(await vfs.exists(`${at}/package.json`))) continue;
      const { version } = JSON.parse(await vfs.readFileText(`${at}/package.json`));
      const text = await vfs.readFileText(`${at}/index.js`).catch(() => '');
      found[dir] = [version, text];
    }
    return found;
  };

  const warned: string[] = [];
  const common: InstallOptions = {
    ...{
      vfs,
      cwd: '/w/app',
      registry,
      runtimeTier: 'coi',
      onWarning: (line) => void warned.push(line),
    },
    scripts: {
      run: async ({ command }) => ({
        ...{ code: command === 'fails' ? 1 : 0, signal: null, stdout: '', stderr: '' },
      }),
      rename: async (from, to) => fsSync.renameSync(from, to),
      remove: (path) => vfs.rm(path, { recursive: true, force: true }),
    },
  };
  await project();
  for (let step = 0; step < 5; step++) {
    const command = pick(['install', 'install', 'ci', 'uninstall', 'edit']);
    history.push(command);
    const before = await snapshot(command === 'ci');
    const own = await copies();
    if (command === 'edit') await project();
    if (next() < 0.15) await vfs.rm('/w/app/package-lock.json', { force: true });
    // What a package of the registry's has inside goes with it.
    for (const name of Object.keys(PUBLISHED))
      if (next() < 0.1 && (await vfs.exists(`/w/app/node_modules/${name}/package.json`)))
        if ((await vfs.readlink(`/w/app/node_modules/${name}`).catch(() => null)) === null)
          await write(`app/node_modules/${name}/node_modules/.cache/x`, name);
    const all = await everything();
    const outcome = await install({
      ...common,
      ...(command === 'ci' && { frozenLockfile: true }),
      ...(command === 'uninstall' && { uninstall: [pick(['a', 'b', 'leaf', 'tool'])] }),
    }).then(() => 'installed', String);
    history.push(outcome.split('\n')[0]!);
    const story = `seed ${seed}: ${history.join(' | ')}`;
    expect([outcome, ...warned].join(), story).not.toContain('is left as it is');
    if (outcome.includes('npm-client.linked-directory'))
      expect(await everything(), story).toEqual(all);
    if (outcome === 'installed' && command !== 'uninstall' && command !== 'edit') {
      const { packages } = JSON.parse(await vfs.readFileText('/w/app/package-lock.json'));
      const placed = needed(packages);
      for (const [path, entry] of Object.entries<LockfileEntry>(packages)) {
        if (command === 'ci' && !placed.has(path)) continue;
        // Not what the package of another installer's store needs.
        if (!entry.resolved || entry.link || !/^(?!.*node_modules\/\.).*node_modules\//.test(path))
          continue;
        const { version } = JSON.parse(await vfs.readFileText(`/w/app/${path}/package.json`));
        expect(version, `${path}, ${story}`).toBe(entry.version);
      }
    }
    const now = await copies();
    for (const [dir, [version, text]] of Object.entries(own)) {
      if (!text.includes('edited')) continue;
      if (dir === 'lib') expect(now[dir], story).toEqual([version, text]);
      if (dir === 'real/a') expect(now[dir], story).toBeDefined();
      if (command !== 'ci' && now[dir]?.[0] === version) expect(now[dir][1], story).toBe(text);
    }
    // `edit` can make a directory a member.
    const theirs = Object.entries(before).filter(([path]) => isTheirs(path, command === 'ci'));
    expect(await snapshot(command === 'ci'), story).toMatchObject(Object.fromEntries(theirs));
  }
}

it.each([0, 1, 2, 3])('what is the user’s stays: part %i', { timeout: 60_000 }, async (part) => {
  for (let seed = part * 100; seed < (part + 1) * 100; seed++) await run(seed);
});
