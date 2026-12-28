/** Off the guest's error: only this realm's runtime asks. */
const unanswered = new WeakSet<object>();

export function markOwnerUnanswered(error: object): void {
  unanswered.add(error);
}

/** The marking SW's own 504: its owner or page alive and blocked (`sync-fs-bridge.ts`). */
export function noCoiOwnerUnanswered(error: unknown): boolean {
  return unanswered.has(error as object);
}
