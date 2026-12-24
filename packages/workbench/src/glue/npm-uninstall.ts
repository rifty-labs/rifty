import type { Lockfile } from '@riftydev/npm-client';
import { DEPENDENCY_SECTIONS, type ProjectPackageJson } from './npm-package-json.ts';

/** npm's names for the command (`npm help uninstall`). */
export const UNINSTALL_ALIASES: ReadonlySet<string> = new Set([
  'uninstall',
  'unlink',
  'remove',
  'rm',
  'r',
  'un',
]);

/** npm takes every save flag here and ignores it. */
export const UNINSTALL_SAVE_FLAG =
  /^-(?:[SPDOEB]|-save(?:-(?:prod|dev|optional|peer|bundle|exact))?)$/;

/** What npm-package-arg reads as a bare name; an archive, a path or a version is not one. */
const PACKAGE_NAME =
  /^(?:@[\w.!~*'()-]+\/(?!\.)|(?![._]|(?:node_modules|favicon\.ico)$|.*\.(?:tgz|tar|tar\.gz)$))[\w.!~*'()-]+$/i;

/** An argument list npm refuses is its own error, unlike the refusals of rifty's parser. */
export function assertUninstallArguments(names: readonly string[]): void {
  if (names.length === 0) throw new Error('Must provide a package name to remove');
  const spec = names.find((name) => !PACKAGE_NAME.test(name));
  if (spec === undefined) return;
  const name = /^(?:@[^@/]+\/)?[^@/.][^@/]*(?=@)/.exec(spec)?.[0] ?? '<pkg>';
  throw new Error(`Remove arguments must only contain package names, eg: npm rm ${name}`);
}

/** package.json without the names, in whichever sections they are. */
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
  const [dependencies, devDependencies, optionalDependencies] = DEPENDENCY_SECTIONS.map(
    without,
  ) as [Record<string, string>, Record<string, string>, Record<string, string>];
  // npm reads the other spelling, `true` and an object, and writes a list under this one.
  const bundled = raw.bundleDependencies ?? raw.bundledDependencies;
  const listed = Array.isArray(bundled)
    ? bundled
    : Object.keys(bundled === true ? dependencies : (bundled ?? {}));
  const kept = listed.filter((name) => !names.includes(name));
  raw.bundleDependencies = kept.length > 0 ? kept : undefined;
  return { ...pkg, raw, dependencies, devDependencies, optionalDependencies };
}

/** What became of each name: npm prints only counts, which hide a typo and a package that stays. */
export function uninstallReport(
  { raw }: ProjectPackageJson,
  names: readonly string[],
  { packages }: Lockfile,
): string {
  const removed: string[] = [];
  let notes = '';
  for (const name of new Set(names)) {
    if (!DEPENDENCY_SECTIONS.some((field) => Object.hasOwn((raw[field] ?? {}) as object, name)))
      notes += `npm: ${name} is not in package.json\n`;
    else if (packages[`node_modules/${name}`])
      notes += `npm: ${name} left package.json, another package still needs it\n`;
    else removed.push(name);
  }
  return `${notes}npm: ${removed.length > 0 ? `removed ${removed.join(' ')}, ` : ''}left`;
}
