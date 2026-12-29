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
  /** A launcher, npm's record: nothing the scripts' host has to know of. */
  removeFile(path: string): Promise<void>;
  /** Aside, and back. */
  move(from: string, to: string): Promise<void>;
  /** A whole `node_modules`, for `npm ci` and an install that has made it: the project's, or that of
   * a linked directory. */
  removeModules(path?: string): Promise<void>;
  /** The project's `node_modules`, or that of a linked directory. */
  isModules(path: string): boolean;
  /** Those that are links: npm puts a directory in place of each. */
  linkedModules(): Promise<readonly string[]>;
  /** Whether a package of the project's can be there. */
  isPlace(path: string): boolean;
  /** Paths links lead to that no registry gave: they are somebody's. */
  readonly targets: ReadonlySet<string>;
}

/** Entries of `node_modules` that are the installer's own beside the packages. */
const OWN_ENTRY = /^(?:\.bin|\.package-lock\.json|\..+-[a-z0-9]{8})$/;
/** Where `treeUndo` keeps a `node_modules` that was a link. */
const ASIDE_MODULES = /^(|.*\/)\.node_modules-[a-z0-9]{8}$/;

export async function treeRemover(
  vfs: Vfs,
  cwd: string,
  /** The locks before the install and after it. */
  locks: readonly (Lockfile | null)[],
  host: Pick<InstallScriptHost, 'remove' | 'rename'> | undefined,
): Promise<TreeRemover> {
  const targets = await linkTargets(vfs, cwd, locks);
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
  const isModules = (path: string) => modules.includes(`${path}/`);
  const assertOurs = async (path: string): Promise<void> => {
    const aside = ASIDE_MODULES.exec(path)?.[1];
    if (aside !== undefined && isModules(`${aside}node_modules`)) return;
    // A link where a `node_modules` belongs.
    if (isModules(path) && (await isLink(path))) return;
    const parts = path.split('/');
    const first = parts.indexOf('node_modules');
    const isInside =
      modules.some((dir) => path.startsWith(dir)) &&
      first < parts.length - 1 &&
      !path.startsWith('../') &&
      normalizePath(path) === path &&
      parts.every(
        (name, index) =>
          parts[index - 1] !== 'node_modules' || !name.startsWith('.') || OWN_ENTRY.test(name),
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
    isModules,
    isPlace: placesBelow(linked),
    async remove(path) {
      await assertOurs(path);
      await rm(path);
    },
    async removeFile(path) {
      await assertOurs(path);
      await vfs.rm(at(path), { force: true });
    },
    async move(from, to) {
      await assertOurs(from);
      if (host === undefined) throw new TypeError('no host to move with');
      await host.rename(at(from), at(to));
    },
    async removeModules(path = 'node_modules') {
      if (!isModules(path)) throw refusal(path, 'it is not a node_modules of the project');
      await rm(path);
    },
    async linkedModules() {
      const found: string[] = [];
      for (const dir of modules) if (await isLink(dir.slice(0, -1))) found.push(dir.slice(0, -1));
      return found;
    },
  };
}

const refusal = (path: string, why: string): Error =>
  Object.assign(new Error(`npm: ${path} is left as it is, the install stops: ${why}`), {
    code: 'EUNSAFEREMOVAL' as const,
    path,
  });

/** By the locks, and by the links at the top of each `node_modules` they name. */
async function linkTargets(
  vfs: Vfs,
  cwd: string,
  locks: readonly (Lockfile | null)[],
): Promise<ReadonlySet<string>> {
  const found = new Set<string>();
  const given = new Set<string>();
  const modules = new Set(['node_modules']);
  for (const lock of locks)
    for (const [path, entry] of Object.entries(lock?.packages ?? {})) {
      if (entry.link) {
        if (!entry.resolved) continue;
        found.add(entry.resolved);
        modules.add(`${entry.resolved}/node_modules`);
      } else if (entry.resolved || entry.integrity) given.add(path);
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
