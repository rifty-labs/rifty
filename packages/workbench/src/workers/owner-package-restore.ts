import type { ReplicaFailureReport } from '@riftydev/vfs/internal';
import type { InstallStampPromotionResult } from '../glue/install-stamp-authority.ts';
import { isStampedTreeDamage, lockfilePath, reportHasFailure } from '../glue/install-stamp.ts';
import { optionalFile } from './owner-package-inputs.ts';
import type { OwnerPackageStateOptions } from './owner-package-types.ts';

/** A saved restore issue clears on storage proof (ADR-0635). A deferred install
 * needs npm's own success, including root scripts outside the FIFO (ADR-0649). */
export function createPackageRestore(options: OwnerPackageStateOptions) {
  // The FIFO orders placement and promotion per root. A root script can replace
  // the tree before npm exits. Only the latest placement's promotion counts.
  type State = 'failed' | 'deferred' | 'saving' | 'kept' | 'exited' | ReplicaFailureReport;
  const missing = new Map<string, State>();

  return {
    opened(root: string, failure: string | undefined) {
      if (failure === undefined) missing.delete(root);
      else missing.set(root, 'failed');
    },
    defer(root: string) {
      missing.set(root, 'deferred');
    },
    async retryStorage(root: string) {
      // The replica report sees the live ledger. After an interruption before
      // promotion there may be no report yet.
      const state = missing.get(root);
      if (state !== 'deferred' && state !== 'kept' && typeof state !== 'object') return;
      const report: ReplicaFailureReport | undefined =
        typeof state === 'object' ? state : await options.flush();
      if (report?.retryReplicaFailures)
        report.retryReplicaFailures((path) => isStampedTreeDamage(path, root));
      else if (report?.total) missing.set(root, report);
    },
    repairLock(root: string) {
      const reason = missing.get(root);
      // Without a replica retry, npm skips a byte-identical lock even if it never landed.
      const path = lockfilePath(root);
      if (reason !== 'failed') {
        if (typeof reason !== 'object' || reason.retryReplicaFailures) return;
        if (!reportHasFailure(reason, (failed) => failed === path)) return;
      }
      const lock = optionalFile(options.fsSync, path);
      if (lock !== null) options.fsSync.writeFileSync(path, lock);
      if (reason !== 'failed') missing.set(root, 'deferred');
    },
    placed(root: string) {
      const state = missing.get(root);
      if (state && state !== 'failed') missing.set(root, 'saving');
    },
    installed(root: string) {
      const state = missing.get(root);
      if (state === 'kept') missing.delete(root);
      else if (state === 'saving') missing.set(root, 'exited');
      else return;
      options.onInstallPending?.(false);
    },
    settled(root: string, result: InstallStampPromotionResult) {
      const state = missing.get(root);
      if (!state) return;
      if (state === 'failed') {
        if (result.status === 'trusted' && missing.delete(root)) options.onPackagesRestored?.();
      } else if (result.status === 'trusted') {
        if (state === 'exited') missing.delete(root);
        else missing.set(root, 'kept');
      } else {
        missing.set(
          root,
          result.status === 'refused' && result.report ? result.report : 'deferred',
        );
        if (state === 'exited') options.onInstallPending?.(true);
      }
    },
  };
}
