import { type MaybeSync, later } from './maybe-sync.ts';

/**
 * Project-VFS admission while a publication barrier holds it (ADR-0667): what arrives waits, in
 * arrival order; on `open` each runs in that turn, so it reaches the package FIFO before anything
 * that arrives after it. One arriving while the gate opens runs after the rest; a barrier one of
 * them requests holds the rest again.
 */
export interface AdmissionGate {
  hold(): void;
  open(): void;
  /** `work` now, or once the gate opens. */
  afterNow<R>(work: () => MaybeSync<R>): MaybeSync<R>;
}

export function createAdmissionGate(): AdmissionGate {
  let held: (() => void)[] | null = null;
  /** The list `open` runs: what arrives meanwhile joins its end. */
  let opening: (() => void)[] | null = null;
  return {
    hold() {
      held ??= [];
    },
    open() {
      const waiting = held ?? [];
      held = null;
      opening = waiting;
      try {
        for (let index = 0; index < waiting.length; ) {
          const next = waiting[index];
          index += 1;
          next?.();
          // `next` may request a barrier: narrowing does not see it.
          const heldAgain = held as (() => void)[] | null;
          if (heldAgain !== null) {
            const rest = waiting.slice(index);
            for (const arrived of heldAgain) rest.push(arrived);
            held = rest;
            return;
          }
        }
      } finally {
        opening = null;
      }
    },
    afterNow<R>(work: () => MaybeSync<R>): MaybeSync<R> {
      const waiting = held ?? opening;
      if (waiting === null) return work();
      return new Promise<R>((resolve) => {
        waiting.push(() => resolve(later(work)));
      });
    },
  };
}
