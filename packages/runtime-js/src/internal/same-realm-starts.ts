/** A same-realm child has started in this realm: a runtime Worker's errors may be its since (B45). */
let started = false;

export function noteSameRealmStart(): void {
  started = true;
}

export const sameRealmChildHasRun = (): boolean => started;
