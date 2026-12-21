export * from './shadow/index.ts';
export { readExistingLockfile } from '../installer-lockfile-reader.ts';
export { lockfileRootMatchesRequest } from '../installer-lockfile-replay.ts';
// What reads an installed tree, as `./installed` gives it.
export {
  DEP_SNAPSHOT_TAR_BLOCK,
  type DepSnapshotTarEntry,
  type IntegrityAlgorithm,
  TARBALL_CACHE_ROOT,
  computeIntegrity,
  depSnapshotTarChecksum,
  failDepSnapshotTar,
  parseIntegrityAlgorithm,
  readDepSnapshotManifest,
  readDepSnapshotTar,
  tarballCachePath,
  validateDepSnapshotEntries,
} from '../installed.ts';

export type { TwinDelivery } from '../twin-delivery.ts';
// Keep registry acquisition and the full rule table off the Workbench startup graph.
export const loadTwinDelivery = () => import('../twin-delivery.ts');
