/** Puts `node_modules` back as it was when an install script fails (npm's rollback). */
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import {
  type PreparedInstallPackage,
  normalizePackageBinSource,
  packageBinPath,
} from './linker.ts';
import type { TreeRemover } from './tree-remover.ts';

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
  remover: TreeRemover,
  incoming: readonly Pick<PreparedInstallPackage, 'relativePath'>[],
): Promise<TreeUndo> {
  const at = (path: string) => joinPath(cwd, path);
  const { remove } = remover;
  const hadTree = await vfs.exists(at('node_modules'));
  const names = async (dir: string) => (await vfs.readdir(at(dir))).map(({ name }) => name);
  /** `exists` follows a link: one to nothing is there too. */
  const isThere = async (path: string) => {
    try {
      if (await vfs.exists(at(path))) return true;
    } catch (error) {
      if ((error as { code?: string }).code !== 'ELINK') throw error;
      // The raw store found a link. Check which entry exists without following it.
    }
    const slash = path.lastIndexOf('/');
    const beside = await names(path.slice(0, slash)).catch((): string[] => []);
    return beside.includes(path.slice(slash + 1));
  };
  /** Every place the install takes, in order: where what stood there is now, null for nothing. */
  const moves: (readonly [path: string, aside: string | null])[] = [];
  for (const { relativePath } of incoming)
    if (!(await isThere(relativePath))) moves.push([relativePath, null]);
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
    await remover.move(path, aside);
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
      if (!hadTree) await remover.removeModules();
      const back = moves.reverse().filter(([path]) => hadTree || !path.startsWith('node_modules/'));
      // First what is new: once a link is back in its place, a path below it is the directory's.
      for (const [path, aside] of back) if (aside === null) await remove(path);
      // The new manifests before any old file; the old one went first, so it is back last.
      for (const [path] of back) if (path.endsWith('/package.json')) await remove(path);
      for (const [path, aside] of back) {
        if (aside === null) continue;
        await (path === 'node_modules' ? remover.removeModules() : remove(path));
        await remover.move(aside, path);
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
