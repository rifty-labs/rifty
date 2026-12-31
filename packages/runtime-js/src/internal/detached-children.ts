/** Children started `detached`: each leads a process group of its own, which a terminal's key passes by. */
const detached = new WeakSet<object>();

export function markDetachedChild(handle: object | null): void {
  if (handle !== null) detached.add(handle);
}

export function isDetachedChild(handle: object | null): boolean {
  return handle !== null && detached.has(handle);
}
