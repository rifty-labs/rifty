// Reading an installed tree — tarball cache layout, lockfile shadow plan and its tier projection,
// dependency-snapshot envelope — without the installer: snapshot apply and a saved open load
// only this. The shell's `npx` reads a package's programs with its `normalizePackageBin`.
export {
  DEP_SNAPSHOT_TAR_BLOCK,
  type DepSnapshotTarEntry,
  depSnapshotTarChecksum,
  failDepSnapshotTar,
  readDepSnapshotManifest,
  readDepSnapshotTar,
  validateDepSnapshotEntries,
} from './dep-snapshot-envelope.ts';
export {
  planShadowSubstitutionsFromLockfile,
  type ShadowSubstitutionPlan,
} from './internal/shadow/planner.ts';
export { reprojectShadowLockfile } from './internal/shadow/runtime-tier.ts';
export type { Lockfile } from './linker.ts';
export { normalizePackageBin } from './package-bin.ts';
export {
  TARBALL_CACHE_ROOT,
  computeIntegrity,
  parseIntegrityAlgorithm,
  tarballCachePath,
  type IntegrityAlgorithm,
} from './tarball-integrity.ts';
