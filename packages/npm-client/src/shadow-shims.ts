/**
 * Install-time application of shadow-registry internals shims (ADR-0188).
 *
 * Data lives in `@riftydev/shadow-registry` (`internalsShims`, keyed by the
 * trigger package's registry name); this adapter owns the companion lockstep
 * contract and the file writes into each pinned copy's actual
 * install path (nested/hoisted-aware) — replacing the playground's boot-time
 * `/workspace`-rooted overlay. Runs on live resolve, lockfile replay, and the
 * eddy-seeded path alike (all converge on `install()`'s post-link step).
 */

import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { type InternalsShim, internalsShims } from '@riftydev/shadow-registry';
import type { Vfs } from '@riftydev/vfs';
import { joinPath } from '@riftydev/vfs/internal';
import { matchesRange } from './semver.ts';

/** Minimal pinned-package view the applier needs. */
export interface ShimTargetPackage {
  readonly name: string;
  /** The package behind an `npm:` alias: a shim is that package's, whatever its directory. */
  readonly registryName?: string;
  readonly version: string;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  /** Project-root-relative install path; absent → flat `node_modules/<name>`. */
  readonly installPath?: string;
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

/**
 * Post-link pass: write every registered shim into its pinned copy's install
 * dir and report one provenance
 * line per applied shim. Deterministic function of the pinned set — replay
 * reproduces byte-identical files.
 */
export async function applyInternalsShims(
  vfs: Vfs,
  cwd: string,
  packages: readonly ShimTargetPackage[],
  report: (line: string) => void,
  checkpoint: () => void = () => {},
): Promise<void> {
  for (const pkg of packages) {
    checkpoint();
    const name = pkg.registryName ?? pkg.name;
    const shim = shimOf(name, pkg.version);
    if (!shim) continue;
    const installPath = pkg.installPath ?? `node_modules/${pkg.name}`;
    for (const [rel, content] of Object.entries(shim.files)) {
      checkpoint();
      const fullPath = joinPath(cwd, `${installPath}/${rel}`);
      await vfs.mkdir(fullPath.slice(0, fullPath.lastIndexOf('/')), { recursive: true });
      checkpoint();
      await vfs.writeFile(fullPath, enc.encode(content));
      checkpoint();
    }
    report(`npm: ${name}@${pkg.version} internals patched from shadow registry`);
  }
}
