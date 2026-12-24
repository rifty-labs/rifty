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

/** A shim written into a sibling directory (`into`) belongs to the name rifty gave, not to an alias. */
function shimOf({ name, registryName = name }: ShimTargetPackage): InternalsShim | undefined {
  const shim = internalsShims[registryName];
  return shim?.into !== undefined && registryName !== name ? undefined : shim;
}

/** User-facing name a shim substitutes (`esbuild` for the wasi-preview1 alias). */
function publicName(name: string, shim: InternalsShim): string {
  return shim.into ?? name;
}

/**
 * Loud range gate: a version of a shimmed package outside the proven range
 * must never get a stale shim silently (backlog contract). No-op for
 * packages without a registered shim, and for a version that ships no native
 * build (rollup before 4): there is nothing to replace.
 */
export function assertShimSupported(pkg: ShimTargetPackage): void {
  const { registryName: name = pkg.name, version, optionalDependencies = {} } = pkg;
  const shim = shimOf(pkg);
  if (!shim || matchesRange(version, shim.range)) return;
  const native = (dependency: string) => dependency.startsWith(`@${name}/${name}-`);
  if (!shim.into && !Object.keys(optionalDependencies).some(native)) return;
  throw new NotImplementedError(
    `shadow-registry.${publicName(name, shim)}@${version}`,
    `internals shim is proven for ${name}@${shim.range} only — see docs/public/compat/incompatible-packages.md`,
  );
}

/**
 * Companion requests a shimmed package needs installed alongside, pinned to
 * EXACTLY the trigger's version (the rollup ↔ @rollup/wasm-node AST buffer
 * layout is version-coupled). The dep walk injects these as extra visits;
 * they are NOT persisted as lockfile dep edges — replay re-derives them from
 * (registry name, version), keeping the lockfile format unchanged (ADR-0188).
 */
export function companionRequestsFor(name: string, version: string): Record<string, string> {
  const shim = internalsShims[name];
  if (!shim?.companions?.length || !matchesRange(version, shim.range)) return {};
  const out: Record<string, string> = {};
  for (const companion of shim.companions) out[companion] = version;
  return out;
}

/** Alias placement: same `node_modules` scope as the trigger, under `into`. */
function aliasInstallPath(installPath: string, name: string, into: string): string {
  const suffix = `node_modules/${name}`;
  if (!installPath.endsWith(suffix)) {
    throw new Error(`Invalid installPath for ${name}: ${installPath}`);
  }
  return `${installPath.slice(0, installPath.length - name.length)}${into}`;
}

const enc = new TextEncoder();

/**
 * Companion lockstep. Needs only the pinned set, so an install checks it before its first write.
 * `wasRequested`: the install asked for that companion, so its absence is a failed download.
 */
export function assertShimCompanions(
  packages: readonly ShimTargetPackage[],
  wasRequested: (companion: string, version: string) => boolean = () => false,
): void {
  const installed = new Set(packages.map((pkg) => `${pkg.name}@${pkg.version}`));
  for (const pkg of packages) {
    for (const companion of Object.keys(
      companionRequestsFor(pkg.registryName ?? pkg.name, pkg.version),
    )) {
      // Fresh installs pin this by construction (the walk injects it); a replayed lockfile can
      // drift, and an optional companion can fail to download. Loud: "authoritative or error".
      if (installed.has(`${companion}@${pkg.version}`)) continue;
      if (wasRequested(companion, pkg.version))
        throw new Error(
          `${companion}@${pkg.version}, which ${pkg.name}@${pkg.version} needs here, could not be downloaded`,
        );
      throw Object.assign(
        new Error(
          `EBROKENLOCK: shadow-registry companion ${companion}@${pkg.version} required by ${pkg.name}@${pkg.version} is not in the installed set (lockfile predates install-time shims or drifted). Delete package-lock.json and re-install.`,
        ),
        { code: 'EBROKENLOCK', packageName: companion, reason: 'companion-drift' as const },
      );
    }
  }
}

/**
 * Post-link pass: write every registered shim into its pinned copy's install
 * dir (alias shims into the sibling dir named `into`), verify companion
 * lockstep, and report one provenance line per applied shim. Deterministic
 * function of the pinned set — replay reproduces byte-identical files.
 */
export async function applyInternalsShims(
  vfs: Vfs,
  cwd: string,
  packages: readonly ShimTargetPackage[],
  report: (line: string) => void,
  checkpoint: () => void = () => {},
): Promise<void> {
  assertShimCompanions(packages);
  const installPaths = new Set(
    packages.map((pkg) => pkg.installPath ?? `node_modules/${pkg.name}`),
  );
  for (const pkg of packages) {
    checkpoint();
    const shim = shimOf(pkg);
    if (!shim) continue;
    assertShimSupported(pkg);
    if (!matchesRange(pkg.version, shim.range)) continue;
    const installPath = pkg.installPath ?? `node_modules/${pkg.name}`;
    for (const companion of shim.companions ?? []) {
      // The companion an update hoisted: its old copy, no longer in the tree, is found first.
      const nested = `${installPath}/node_modules/${companion}`;
      if (installPaths.has(nested)) continue;
      await vfs.rm(joinPath(cwd, nested), { recursive: true, force: true });
      checkpoint();
    }
    const targetRel = shim.into ? aliasInstallPath(installPath, pkg.name, shim.into) : installPath;
    for (const [rel, content] of Object.entries(shim.files)) {
      checkpoint();
      const fullPath = joinPath(cwd, `${targetRel}/${rel}`);
      await vfs.mkdir(fullPath.slice(0, fullPath.lastIndexOf('/')), { recursive: true });
      checkpoint();
      await vfs.writeFile(fullPath, enc.encode(content));
      checkpoint();
    }
    report(
      `npm: ${publicName(pkg.registryName ?? pkg.name, shim)}@${pkg.version} internals patched from shadow registry`,
    );
  }
}
