import type { RuntimeController, RuntimeEvent } from '@riftydev/runtime-js';

/** One subscription owner from opening through replacement Workers. */
export function createSandboxEvents() {
  const handlers = new Set<(event: RuntimeEvent) => void>();
  let over = false;
  const on: RuntimeController['on'] = (handler) => {
    if (!over) handlers.add(handler);
    return () => handlers.delete(handler);
  };
  // A handler may cause the next event (`stopResident()`): every handler hears this one first.
  const waiting: (() => void)[] = [];
  const inTurn = (step: () => void): void => {
    if (waiting.push(step) > 1) return;
    for (const next of waiting) next();
    waiting.length = 0;
  };
  return {
    on,
    /** At once: a handler that disposes is the last to hear (ADR-0377). */
    clear() {
      over = true;
      handlers.clear();
    },
    emit: (event: RuntimeEvent) =>
      inTurn(() => {
        for (const handler of handlers) {
          try {
            handler(event);
          } catch (error) {
            console.error('runtime listener threw', error);
          }
        }
      }),
  };
}
