import { shellCommandExitCode } from '@riftydev/io';
import type { ShellCommandResult } from '@riftydev/shell';
import type { PersistFailureReport } from '@riftydev/vfs';
import type { InstallStampPromotionResult } from '../glue/install-stamp-authority.ts';
import { lockfilePath, reportHasFailure } from '../glue/install-stamp.ts';
import { optionalFile } from './owner-package-inputs.ts';
import type { OwnerPackageStateOptions } from './owner-package-types.ts';

/** A saved restore issue clears on storage proof (ADR-0635). A deferred install
 * needs npm's own success, including root scripts outside the FIFO (ADR-0649). */
export function createPackageRestore(options: OwnerPackageStateOptions) {
  const missing = new Map<string, 'failed' | 'deferred' | 'lock-refused'>();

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
    async checkInterruptedLock(root: string) {
      // Aborted after writing the lock but before promotion: read its ledger on retry.
      if (missing.get(root) === 'deferred' && options.fsSync.existsSync(lockfilePath(root)))
        noteDamage(root, await options.flush());
    },
    repairLock(root: string) {
      const reason = missing.get(root);
      if (reason !== 'failed' && reason !== 'lock-refused') return;
      // npm skips byte-identical writes, including a lock storage refused.
      const path = lockfilePath(root);
      const lock = optionalFile(options.fsSync, path);
      if (lock !== null) options.fsSync.writeFileSync(path, lock);
    },
    invocation() {
      let placed: string | undefined;
      let kept: boolean | undefined;
      let succeeded = false;
      return {
        placed(root: string) {
          placed = root;
        },
        finished(exit: ShellCommandResult) {
          if (placed === undefined || shellCommandExitCode(exit) !== 0) return;
          const reason = missing.get(placed);
          if (!reason || reason === 'failed' || kept === false) return;
          succeeded = true;
          if (kept) missing.delete(placed);
          options.onInstallPending?.(false);
        },
        settled(root: string, result: InstallStampPromotionResult) {
          const reason = missing.get(root);
          if (!reason) return;
          kept = result.status === 'trusted';
          if (reason === 'failed') {
            if (kept && missing.delete(root)) options.onPackagesRestored?.();
          } else if (kept) {
            if (succeeded) missing.delete(root);
          } else {
            if (result.status === 'refused') noteDamage(root, result.report);
            if (succeeded) options.onInstallPending?.(true);
          }
        },
      };
    },
  };
}
