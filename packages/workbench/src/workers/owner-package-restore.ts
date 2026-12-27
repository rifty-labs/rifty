import type { PersistFailureReport } from '@riftydev/vfs';
import type { InstallStampPromotionResult } from '../glue/install-stamp-authority.ts';
import { isStampedTreeDamage, lockfilePath, reportHasFailure } from '../glue/install-stamp.ts';
import { optionalFile } from './owner-package-inputs.ts';
import type { OwnerPackageStateOptions } from './owner-package-types.ts';

/** A saved restore issue clears on storage proof (ADR-0635). A deferred install
 * needs npm's own success, including root scripts outside the FIFO (ADR-0649). */
export function createPackageRestore(options: OwnerPackageStateOptions) {
  // The FIFO orders placement and promotion per root. A root script can replace
  // the tree before npm exits. Only the latest placement's promotion counts.
  type State = 'failed' | 'deferred' | 'lock-refused' | 'saving' | 'kept' | 'exited';
  const missing = new Map<string, State>();

  function noteDamage(root: string, report?: PersistFailureReport) {
    if (report && reportHasFailure(report, (path) => path === lockfilePath(root)))
      missing.set(root, 'lock-refused');
  }

  return {
    opened(root: string, failure: string | undefined) {
      if (failure === undefined) missing.delete(root);
      else missing.set(root, 'failed');
    },
    defer(root: string) {
      missing.set(root, 'deferred');
    },
    async retryStorage(root: string) {
      const state = missing.get(root);
      if (state !== 'deferred' && state !== 'kept') return;
      if (options.fsSync.retryReplica) {
        options.fsSync.retryReplica((path) => isStampedTreeDamage(path, root));
      } else if (options.fsSync.existsSync(lockfilePath(root))) {
        // An interrupted lock write may have failed before promotion.
        noteDamage(root, await options.flush());
      }
    },
    repairLock(root: string) {
      const reason = missing.get(root);
      if (reason !== 'failed' && reason !== 'lock-refused') return;
      // npm skips byte-identical writes, including a lock storage refused.
      const path = lockfilePath(root);
      const lock = optionalFile(options.fsSync, path);
      if (lock !== null) options.fsSync.writeFileSync(path, lock);
      if (reason === 'lock-refused') missing.set(root, 'deferred');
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
        missing.set(root, 'deferred');
        if (!options.fsSync.retryReplica && result.status === 'refused')
          noteDamage(root, result.report);
        if (state === 'exited') options.onInstallPending?.(true);
      }
    },
  };
}
