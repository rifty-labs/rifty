/**
 * Install-time application of shadow-registry internals shims (ADR-0188).
 *
 * Data lives in `@riftydev/shadow-registry` (`internalsShims`, keyed by the
 * trigger package's registry name); this adapter owns the companion lockstep
 * contract and the files `install()` writes in place of a package's own, in the same write: a
 * program beside the install never loads the published ones. Live resolve, lockfile replay and the
 * eddy-seeded path alike.
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { type InternalsShim, internalsShims } from '@riftydev/shadow-registry';
import { matchesRange } from './semver.ts';

/** Minimal pinned-package view the applier needs. */
export interface ShimTargetPackage {
  readonly name: string;
  /** The package behind an `npm:` alias: a shim is that package's, whatever its directory. */
  readonly registryName?: string;
  readonly version: string;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
}

/**
 * Loud range gate: a version of a shimmed package outside the proven range
 * must never get a stale shim silently (backlog contract). No-op for
 * packages without a registered shim, and for a version that ships no native
 * build (rollup before 4): there is nothing to replace.
 */
export function assertShimSupported(pkg: ShimTargetPackage): void {
  const { registryName: name = pkg.name, version, optionalDependencies = {} } = pkg;
  const shim = internalsShims[name];
  if (!shim || matchesRange(version, shim.range)) return;
  const native = (dependency: string) => dependency.startsWith(`@${name}/${name}-`);
  if (!Object.keys(optionalDependencies).some(native)) return;
  throw new NotImplementedError(
    `shadow-registry.${name}@${version}`,
    `internals shim is proven for ${name}@${shim.range} only — see docs/public/compat/incompatible-packages.md`,
  );
}

/**
 * The packages a shimmed one needs beside it: rollup's twin at rollup's own version (their AST
 * buffer is version-coupled). No edge of the lock: they follow from the name and version (ADR-0188).
 */
export function companionRequestsFor(name: string, version: string): Record<string, string> {
  const shim = shimOf(name, version);
  return Object.fromEntries(
    Object.entries(shim?.companions ?? {}).map(([companion, wanted]) => [
      companion,
      wanted === '$version' ? version : wanted,
    ]),
  );
}

/** Whether rifty replaces files of the package itself: its install scripts build what they replace. */
export function isPatched(name: string, version: string): boolean {
  return shimOf(name, version) !== undefined;
}

function shimOf(name: string, version: string): InternalsShim | undefined {
  const shim = internalsShims[name];
  return shim && matchesRange(version, shim.range) ? shim : undefined;
}

const enc = new TextEncoder();

/** What rifty writes in a package of its own files, by path: a function of its name and version. */
export function shimFilesOf(pkg: ShimTargetPackage): Record<string, Uint8Array> | undefined {
  const shim = shimOf(pkg.registryName ?? pkg.name, pkg.version);
  return (
    shim &&
    Object.fromEntries(Object.entries(shim.files).map(([path, text]) => [path, enc.encode(text)]))
  );
}

/** One provenance line per patched package. */
export function reportInternalsShims(
  packages: readonly ShimTargetPackage[],
  report: (line: string) => void,
): void {
  for (const { registryName, name: directory, version } of packages) {
    const name = registryName ?? directory;
    if (isPatched(name, version))
      report(`npm: ${name}@${version} internals patched from shadow registry`);
  }
}
