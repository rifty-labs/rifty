import type { Lockfile } from '@riftydev/npm-client';
import type { Vfs } from '@riftydev/vfs';
import type { ProjectPackageJson } from './npm-package-json.ts';

/** npm's names for the command (`npm help uninstall`). */
export const UNINSTALL_ALIASES: ReadonlySet<string> = new Set([
  'uninstall',
  'unlink',
  'remove',
  'rm',
  'r',
  'un',
]);

/** npm's refusal of an argument list, or null. A version (`ms@2`) or a path is not a name. */
export function uninstallArgumentError(names: readonly string[]): string | null {
  if (names.length === 0) return 'npm: Must provide a package name to remove\n';
  const spec = names.find((name) => !/^(?:@[^@/]+\/)?[^@/.][^@/]*$/.test(name));
  if (spec === undefined) return null;
  const name = /^(?:@[^@/]+\/)?[^@/.][^@/]*(?=@)/.exec(spec)?.[0] ?? '<pkg>';
  return `npm: Remove arguments must only contain package names, eg: npm rm ${name}\n`;
}

/** package.json without the names, in whichever sections they are: npm ignores `--save-dev` here. */
export function withoutPackages(
  pkg: ProjectPackageJson,
  names: readonly string[],
): ProjectPackageJson {
  const raw = { ...pkg.raw };
  const without = (field: string): Record<string, string> => {
    const kept = Object.entries((raw[field] ?? {}) as Record<string, string>).filter(
      ([name]) => !names.includes(name),
    );
    if (kept.length > 0) raw[field] = Object.fromEntries(kept);
    else delete raw[field];
    return Object.fromEntries(kept);
  };
  const dependencies = without('dependencies');
  const devDependencies = without('devDependencies');
  const optionalDependencies = without('optionalDependencies');
  if (raw.peerDependencies !== undefined) without('peerDependencies');
  for (const field of ['bundleDependencies', 'bundledDependencies']) {
    const bundled = raw[field];
    if (!Array.isArray(bundled)) continue;
    const kept = bundled.filter((name) => !names.includes(name));
    if (kept.length > 0) raw[field] = kept;
    else delete raw[field];
  }
  return { ...pkg, raw, dependencies, devDependencies, optionalDependencies };
}

/** The installer rewrites the lock root's installed sections; npm keeps these two in step as well. */
export async function dropFromLockRoot(vfs: Vfs, cwd: string, pkg: ProjectPackageJson) {
  const path = `${cwd}/package-lock.json`;
  const text = await vfs.readFileText(path);
  const lockfile = JSON.parse(text) as Lockfile;
  const root = lockfile.packages[''] as Record<string, unknown> | undefined;
  for (const field of ['peerDependencies', 'bundleDependencies']) {
    if (root?.[field] === undefined) continue;
    if (pkg.raw[field] === undefined) delete root[field];
    else root[field] = pkg.raw[field];
  }
  const updated = `${JSON.stringify(lockfile, null, 2)}\n`;
  if (updated !== text) await vfs.writeFile(path, updated);
}
