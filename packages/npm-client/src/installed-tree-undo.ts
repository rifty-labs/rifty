/** Puts `node_modules` back as it was when an install script fails (npm's rollback). */
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import type { InstallScriptHost } from './install-scripts.ts';
import { treeReader } from './installed-tree-cleanup.ts';
import {
  type PreparedInstallPackage,
  normalizePackageBinSource,
  packageBinPath,
} from './linker.ts';

export interface TreeUndo {
  /** Moves a package, or an entry inside one, aside instead of removing it; as in npm, the commands
   * of the package go with it. */
  discard(path: string): Promise<void>;
  /** Makes room for a command, or takes it away. */
  vacate(path: string): Promise<void>;
  undo(): Promise<void>;
  /** The install is done: what was moved aside goes. */
  done(): Promise<void>;
}

/** The package a path is in, or is: the last one it names. */
const PACKAGE = /^((?:.*\/)?node_modules)\/(?:@[^/]+\/)?[^/]+/;

/** Taken before the first change. */
export async function treeUndo(
  vfs: Vfs,
  cwd: string,
  host: Pick<InstallScriptHost, 'rename' | 'remove'>,
  incoming: readonly PreparedInstallPackage[],
): Promise<TreeUndo> {
  const at = (path: string) => joinPath(cwd, path);
  const remove = (path: string) => host.remove(at(path));
  const hadTree = await vfs.exists(at('node_modules'));
  const names = async (dir: string) => (await vfs.readdir(at(dir))).map(({ name }) => name);
  /** `exists` follows a link: one to nothing is there too. */
  const isThere = async (path: string, before?: ReturnType<typeof treeReader>) => {
    if (await vfs.exists(at(path))) return true;
    const slash = path.lastIndexOf('/');
    const dir = path.slice(0, slash);
    const name = path.slice(slash + 1);
    if (before) return (await before.list(dir).catch(() => undefined))?.has(name) ?? false;
    return (await names(dir).catch((): string[] => [])).includes(name);
  };
  /** Every place the install takes, in order: where what stood there is now, null for nothing. */
  const moves: (readonly [path: string, aside: string | null])[] = [];
  {
    // No writes during preparation. A later vacate must see even a newly dangling command.
    const before = incoming.length > 1 ? treeReader(vfs, cwd) : undefined;
    for (const { relativePath } of incoming)
      if (!(await isThere(relativePath, before))) moves.push([relativePath, null]);
  }
  const trash: string[] = [];
  /** npm's place for what goes: `.name-hash` beside it. */
  const newAside = (path: string) => {
    const slash = path.lastIndexOf('/') + 1;
    const suffix = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    const aside = `${path.slice(0, slash)}.${path.slice(slash)}-${suffix}`;
    trash.push(aside);
    return aside;
  };
  /** Where the entries of a package go. */
  const asides = new Map<string, string>();
  /** What was in a directory some of whose entries went. */
  const emptied = new Map<string, ReadonlySet<string>>();
  const move = async (path: string, aside: string) => {
    await host.rename(at(path), at(aside));
    moves.push([path, aside]);
  };
  const commandsOf = async (pkg: string, nodeModulesDir: string): Promise<readonly string[]> => {
    try {
      const { name, bin } = JSON.parse(await vfs.readFileText(at(`${pkg}/package.json`)));
      return normalizePackageBinSource({ package: { name, bin }, nodeModulesDir }).map(
        packageBinPath,
      );
    } catch {
      return []; // No package, or a torn one: nothing says what commands it has.
    }
  };
  const vacate = async (path: string) => {
    if (await isThere(path)) await move(path, newAside(path));
    else moves.push([path, null]);
  };
  return {
    vacate,
    async discard(path) {
      const [pkg, nodeModulesDir] = PACKAGE.exec(path) as unknown as [string, string];
      let aside = asides.get(pkg);
      if (aside === undefined)
        for (const command of await commandsOf(pkg, nodeModulesDir)) await vacate(command);
      if (aside === undefined || pkg === path) {
        aside = newAside(pkg);
        asides.set(pkg, aside);
      }
      if (pkg !== path) {
        const dir = path.slice(0, path.lastIndexOf('/'));
        if (!emptied.has(dir)) emptied.set(dir, new Set(await names(dir)));
        await vfs.mkdir(at(aside + dir.slice(pkg.length)), { recursive: true });
        aside += path.slice(pkg.length);
      }
      await move(path, aside);
    },
    async undo() {
      if (!hadTree) return remove('node_modules');
      for (const [path, aside] of moves.reverse()) {
        await remove(path);
        if (aside !== null) await host.rename(at(aside), at(path));
      }
      for (const [dir, before] of emptied)
        for (const name of await names(dir)) if (!before.has(name)) await remove(`${dir}/${name}`);
      for (const aside of trash) await remove(aside);
    },
    async done() {
      for (const aside of trash) await remove(aside);
    },
  };
}
