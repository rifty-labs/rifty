/**
 * The one way the installer takes anything off the disk (`check:npm-removals`). It takes what an
 * installer has put into a `node_modules` of the project and nothing else: not through a link, not a
 * link's target, not a directory around one. Asked for anything else it refuses by the path.
 */
import type { Vfs } from '@riftydev/vfs';
import { joinPath, normalizePath } from '@riftydev/vfs/internal';
import type { InstallScriptHost } from './install-scripts.ts';
import type { Lockfile } from './linker.ts';
import { placesBelow } from './lockfile-lookup.ts';

export interface TreeRemover {
  remove(path: string): Promise<void>;
  /** A launcher, npm's record: nothing the scripts' host has to know of. `recursive`: a directory too. */
  removeFile(path: string, recursive?: boolean): Promise<void>;
  /** Aside, and back. */
  move(from: string, to: string): Promise<void>;
  /** The project's whole `node_modules`, for `npm ci` and an install that has made it. */
  removeModules(): Promise<void>;
  /** All that is in the `node_modules` of these members, for `npm ci`. */
  emptyModules(members: readonly string[]): Promise<void>;
  /** Whether the project's `node_modules` is a link: npm puts a directory in its place. */
  isModulesLink(): Promise<boolean>;
  /** Whether a package of the project's can be there. */
  isPlace(path: string): boolean;
  /** Paths links lead to that no registry gave: they are somebody's. */
  readonly targets: ReadonlySet<string>;
}

/** Entries of `node_modules` that are the installer's own beside the packages. */
const OWN_ENTRY = /^(?:\.bin|\.package-lock\.json|\..+-[a-z0-9]{8})$/;
/** Where `treeUndo` keeps a `node_modules` that was a link. */
const ASIDE_MODULES = /^\.node_modules-[a-z0-9]{8}$/;

export async function treeRemover(
  vfs: Vfs,
  cwd: string,
  /** The locks before the install and after it. */
  locks: readonly (Lockfile | null)[],
  host: Pick<InstallScriptHost, 'remove' | 'rename'> | undefined,
): Promise<TreeRemover> {
  const given = new Set(
    locks.flatMap((lock) =>
      Object.entries(lock?.packages ?? {}).flatMap(([path, { link, resolved, integrity }]) =>
        !link && (resolved || integrity) ? [path] : [],
      ),
    ),
  );
  const targets = await linkTargets(vfs, cwd, locks, given);
  const linked = locks.flatMap((lock) =>
    Object.values(lock?.packages ?? {}).flatMap(({ link, resolved }) =>
      link && resolved ? [resolved] : [],
    ),
  );
  const modules = ['node_modules/', ...linked.map((dir) => `${dir}/node_modules/`)];
  const at = (path: string) => joinPath(cwd, path);
  const rm = (path: string) =>
    host?.remove(at(path)) ?? vfs.rm(at(path), { recursive: true, force: true });
  const isLink = (path: string) =>
    vfs.readlink(at(path)).then(
      () => true,
      () => false,
    );
  const assertOurs = async (path: string): Promise<void> => {
    if (ASIDE_MODULES.test(path) || (path === 'node_modules' && (await isLink(path)))) return;
    const parts = path.split('/');
    const first = parts.indexOf('node_modules');
    const isInside =
      modules.some((dir) => path.startsWith(dir)) &&
      first < parts.length - 1 &&
      !path.startsWith('../') &&
      normalizePath(path) === path &&
      // The store of another installer is not ours; all inside a package of the registry's is.
      parts.every(
        (name, index) =>
          parts[index - 1] !== 'node_modules' ||
          !name.startsWith('.') ||
          OWN_ENTRY.test(name) ||
          parts.some((_, end) => end < index && given.has(parts.slice(0, end).join('/'))),
      );
    if (!isInside) throw refusal(path, 'it is not in a node_modules of the project');
    // Above the first `node_modules` the user keeps directories as they like.
    for (let end = first + 1; end < parts.length; end++)
      if (await isLink(parts.slice(0, end).join('/')))
        throw refusal(path, `${parts.slice(0, end).join('/')} is a link`);
    // A link itself can go.
    if (await isLink(path)) return;
    for (const target of targets)
      if (target === path || target.startsWith(`${path}/`))
        throw refusal(path, `a link leads to ${target}`);
  };
  return {
    targets,
    isPlace: placesBelow(linked),
    async remove(path) {
      await assertOurs(path);
      await rm(path);
    },
    async removeFile(path, recursive = false) {
      await assertOurs(path);
      await vfs.rm(at(path), { recursive, force: true });
    },
    async move(from, to) {
      await assertOurs(from);
      if (host === undefined) throw new TypeError('no host to move with');
      await host.rename(at(from), at(to));
    },
    removeModules: async () => void (await rm('node_modules')),
    async emptyModules(members) {
      const dirs = members.map((member) => `${member}/node_modules`);
      // npm goes through it, wherever it leads.
      for (const dir of dirs) if (await isLink(dir)) throw refusal(dir, 'it is a link');
      for (const dir of dirs)
        for (const { name } of await vfs.readdir(at(dir)).catch(() => []))
          await rm(`${dir}/${name}`);
    },
    isModulesLink: () => isLink('node_modules'),
  };
}

const refusal = (path: string, why: string): Error =>
  Object.assign(new Error(`npm: ${path} is left as it is, the install stops: ${why}`), {
    code: 'EUNSAFEREMOVAL' as const,
    path,
  });

/** By the locks, and by the links at the top of each `node_modules` they name; not `given`: the registry's. */
async function linkTargets(
  vfs: Vfs,
  cwd: string,
  locks: readonly (Lockfile | null)[],
  given: ReadonlySet<string>,
): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  const modules = new Set(['node_modules']);
  for (const lock of locks)
    for (const entry of Object.values(lock?.packages ?? {})) {
      if (!entry.link || !entry.resolved) continue;
      found.add(entry.resolved);
      modules.add(`${entry.resolved}/node_modules`);
    }
  const root = joinPath(cwd, '.');
  const follow = async (dir: string, name: string) => {
    let [at, hops] = [joinPath(root, dir, name), 0];
    for (;;) {
      const text = await vfs.readlink(at).catch(() => null);
      if (text === null || hops++ > 40) return;
      at = text.startsWith('/') ? joinPath('/', text) : joinPath(at, '..', text);
      if (at.startsWith(`${root === '/' ? '' : root}/`))
        found.add(at.slice(root === '/' ? 1 : root.length + 1));
    }
  };
  for (const dir of modules) {
    const entries = await vfs.readdir(joinPath(root, dir)).catch(() => []);
    for (const { name, isDirectory, isSymbolicLink } of entries) {
      if (isSymbolicLink) await follow(dir, name);
      else if (isDirectory && name.startsWith('@'))
        for (const scoped of await vfs.readdir(joinPath(root, dir, name)))
          if (scoped.isSymbolicLink) await follow(`${dir}/${name}`, scoped.name);
    }
  }
  return new Set([...found].filter((path) => !given.has(path)));
}
