/**
 * What rifty keeps once per realm, whichever bundle's copy of a module asks: a Worker bootstrap and its
 * entry can hold separate copies. One non-enumerable symbol of the global, the only name of rifty's own
 * state a program can see (compat process.md, "Global names"). Each value's owner names its key.
 */
const KEY = Symbol.for('rifty.realm.v1');

/** The record, if any module of the realm made one: for code that also runs in a consumer's own process. */
export function existingRealmRecord(): Record<PropertyKey, unknown> | undefined {
  return (globalThis as { [KEY]?: Record<PropertyKey, unknown> })[KEY];
}

/** For what a module that also loads in a consumer's own process keeps at a call, not on load. */
export function openRealmRecord(): Record<PropertyKey, unknown> {
  const existing = existingRealmRecord();
  if (existing !== undefined) return existing;
  const record: Record<PropertyKey, unknown> = Object.create(null);
  Object.defineProperty(globalThis, KEY, { value: record });
  return record;
}

// Pure for bundlers: a bundle that only asks for an existing record makes none.
export const realmRecord: Record<PropertyKey, unknown> = /* @__PURE__ */ openRealmRecord();
