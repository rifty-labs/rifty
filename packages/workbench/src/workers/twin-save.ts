import type { TwinSave } from '@riftydev/npm-client/internal';
import type { PersistFailureReport } from '@riftydev/vfs';
import { reportHasFailure } from '../glue/install-stamp.ts';

/** What the full ledger says of a twin's cache (ADR-0614): a refusal before a write that still goes on. */
export function twinSave(
  report: PersistFailureReport | undefined,
  inside: (path: string) => boolean,
): TwinSave {
  let said: TwinSave = 'saved';
  if (report)
    reportHasFailure(report, (path, failure) => {
      if (!inside(path)) return false;
      if (!failure?.unsettled) {
        said = { refused: failure?.message ?? 'unknown' };
        return true;
      }
      said = 'unsettled';
      return false;
    });
  return said;
}
