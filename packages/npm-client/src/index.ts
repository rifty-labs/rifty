export { matchesRange, pickBestVersion, compare, parse } from './semver.ts';
export {
  KeyNotSentError,
  RegistryClient,
  getRegistryBaseUrl,
  type PackageRegistry,
  type Packument,
  type RegistryClientOptions,
  type RegistryRequestOptions,
  type VersionManifest,
  type Fetcher,
} from './registry.ts';
export { extractTarGz, parseTarEntries } from './unpacker.ts';
export {
  EDDY_BUNDLE_FORMAT,
  // Fixed member names, exported so eddy's durable store validates the SAME
  // container layout the client streams (no cross-package string drift).
  LOCKFILE_FILE,
  MANIFEST_FILE,
  bundleLockfile,
  packEddyBundle,
  unpackEddyBundle,
  type EddyBundleContents,
  type EddyBundleManifestV1,
  type EddyBundleSource,
  type EddyBundleTarballEntry,
  type UnpackedEddyBundleContents,
} from './eddy-bundle.ts';
export {
  startEddyPrefetch,
  type EddyPrefetchHandle,
  type StartEddyPrefetchOptions,
} from './eddy-prefetch.ts';
export {
  resolveEddyClosure,
  type EddyClosureSummary,
  type ResolveEddyClosureOptions,
} from './eddy-revalidate.ts';
export {
  bundleUrlFor,
  canonicalEddyRequestKey,
  eddyRequestFromPackageJson,
  // One wire-protocol home for the durable-store proof header — the server
  // sets it, the client gates learning on it (no cross-package string drift,
  // same rationale as MANIFEST_FILE/LOCKFILE_FILE above).
  EDDY_STORE_DURABLE_HEADER,
  type EddyRequestBody,
} from './eddy-request.ts';
export {
  link,
  type Lockfile,
  type NormalizedResolvedPackage,
  type ResolvedPackage,
} from './linker.ts';
export type { NormalizedPackageBin, PackageBin } from './package-bin.ts';
export { closureHashOf, canonicalClosureJson } from './closure-hash.ts';
export {
  type JsonLayout,
  jsonLayout,
  serializePackageJson,
  serializeWithLayout,
} from './package-json.ts';
// The bundle-adoption completeness gate, shared so eddy's durable store
// validates objects EXACTLY as strictly as the client adopts them (a store
// hit a client would reject must read as a miss and self-heal).
export { bundleCompletenessGap } from './installer-lockfile-reader.ts';
export type { NpmTreeOptions } from './ideal-tree.ts';
export type { OverrideMap } from './overrides.ts';
export {
  InstallScriptError,
  type InstallScript,
  type InstallScriptEvent,
  type InstallScriptExit,
  type InstallScriptHost,
  type InstallScriptPackage,
} from './install-scripts.ts';
export {
  install,
  type InstallAcquisitionProvenance,
  type InstallOptions,
  type InstallPackageProvenance,
  type InstallProgressEvent,
  type InstallResolution,
  type InstallResult,
  type PackageTransport,
  type PackumentCacheLike,
} from './installer.ts';
export {
  TARBALL_CACHE_ROOT,
  VfsTarballCache,
  computeIntegrity,
  parseIntegrityAlgorithm,
  tarballCachePath,
  type IntegrityAlgorithm,
  type TarballCache,
} from './tarball-cache.ts';
export type { NpmWorkspacesRequest } from './npm-workspaces.ts';
/** The packages a `workspace` setting chooses, as npm 11.21.3 finds them. */
export const npmWorkspaces: typeof import('./npm-workspaces.ts').npmWorkspaces = async (...args) =>
  (await import('./npm-workspaces.ts')).npmWorkspaces(...args);
