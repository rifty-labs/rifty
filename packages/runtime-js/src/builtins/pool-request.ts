import { admitPool } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import { holdHostIo } from './host-async-hold.ts';
import { forItsProcess, sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { queueRequestTurn } from './timers.ts';

/**
 * A request `dns` makes of Node's pool or of c-ares. It is the asking process's, a same-realm child's too:
 * that loop waits for `answer`, which does not come once the process has ended. `kind`: as
 * `process.getActiveResourcesInfo()` names it.
 */
export function askPool(answer: () => void, kind?: string): void {
  const owner = sameRealmCallbacks();
  const run = forItsProcess(answer);
  // The realm's own loop is held by the turn.
  const release = owner && holdHostIo(owner);
  queueRequestTurn(
    bindFrame(() => {
      release?.();
      admitPool(run);
    }),
    kind,
  );
}
