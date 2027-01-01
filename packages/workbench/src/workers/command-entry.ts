import { asyncContext, runInFrame, startOwner } from '@riftydev/io/internal';
import { type RunNodeEntryOptions, runNodeEntry } from '@riftydev/runtime-js/internal';

/**
 * A program in the no-COI realm. Beside a page that has evaluated, its work carries an owner, so that its end
 * tells its own from work of nobody known (ADR-0748 §3). Beside none it runs in no frame.
 */
export function runCommandEntry(entry: RunNodeEntryOptions): Promise<void> {
  const owner = startOwner(asyncContext.active);
  if (owner === null) return runNodeEntry(entry);
  return runInFrame(owner, () => runNodeEntry(entry), undefined, []) as Promise<void>;
}
