/** Puts `node_modules` back as it was when an install script fails (npm's rollback). */
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import type { InstallScriptHost } from './install-scripts.ts';
import type { SettledPackageBins } from './installer-bin-claims.ts';
import { type PreparedInstallPackage, packageBinPath } from './linker.ts';

export interface TreeUndo {
  /** Moves a package, or an entry inside one, aside instead of removing it. */
  discard(path: string): Promise<void>;
  /** The commands of what is replaced or removed go before any script runs, as in npm. */
  retireCommands(): Promise<void>;
  undo(): Promise<void>;
  /** The install is done: what was moved aside goes. */
  done(): Promise<void>;
}

/** The package a path is in, or is: the last one it names. */
const PACKAGE = /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/;

/** Taken before the first change. */
export async function treeUndo(
  vfs: Vfs,
  cwd: string,
  host: Pick<InstallScriptHost, 'rename' | 'remove'>,
  incoming: readonly PreparedInstallPackage[],
  bins: SettledPackageBins,
): Promise<TreeUndo> {
  const at = (path: string) => joinPath(cwd, path);
  const remove = (path: string) => host.remove(at(path));
  const hadTree = await vfs.exists(at('node_modules'));
  const added: string[] = [];
  const replaced = new Set<string>();
  for (const { relativePath } of incoming)
    if (await vfs.exists(at(relativePath))) replaced.add(relativePath);
    else added.push(relativePath);
  const commands: (readonly [path: string, before: Uint8Array | null])[] = [];
  for (const path of [...bins.links.map(packageBinPath), ...bins.removed])
    commands.push([path, (await vfs.exists(at(path))) ? await vfs.readFile(at(path)) : null]);
  const moved = new Map<string, string>();
  /** npm's place for what goes: `.name-hash` beside the package. */
  const asides = new Map<string, string>();
  /** What was in a directory some of whose entries went. */
  const emptied = new Map<string, ReadonlySet<string>>();
  const names = async (dir: string) => (await vfs.readdir(at(dir))).map(({ name }) => name);
  return {
    async discard(path) {
      const pkg = PACKAGE.exec(path)![0];
      let aside = asides.get(pkg);
      if (aside === undefined || pkg === path) {
        const slash = pkg.lastIndexOf('/') + 1;
        const suffix = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
        aside = `${pkg.slice(0, slash)}.${pkg.slice(slash)}-${suffix}`;
        asides.set(pkg, aside);
      }
      if (pkg !== path) {
        const dir = path.slice(0, path.lastIndexOf('/'));
        if (!emptied.has(dir)) emptied.set(dir, new Set(await names(dir)));
        await vfs.mkdir(at(aside + dir.slice(pkg.length)), { recursive: true });
        aside += path.slice(pkg.length);
      }
      await host.rename(at(path), at(aside));
      moved.set(path, aside);
    },
    async retireCommands() {
      const replacing = bins.links.filter(({ nodeModulesDir, owner }) =>
        replaced.has(`${nodeModulesDir}/${owner}`),
      );
      for (const path of [...replacing.map(packageBinPath), ...bins.removed]) await remove(path);
    },
    async undo() {
      if (!hadTree) return remove('node_modules');
      for (const path of added) await remove(path);
      for (const [path, before] of commands) {
        if (before === null) await remove(path);
        else await vfs.writeFile(at(path), before);
      }
      // The last one moved may stand in the place of an earlier one.
      for (const [path, aside] of [...moved].reverse()) {
        await remove(path);
        await host.rename(at(aside), at(path));
      }
      for (const [dir, before] of emptied)
        for (const name of await names(dir)) if (!before.has(name)) await remove(`${dir}/${name}`);
      for (const aside of asides.values()) await remove(aside);
    },
    async done() {
      for (const aside of asides.values()) await remove(aside);
    },
  };
}
