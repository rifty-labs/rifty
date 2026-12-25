/** The realm's globals before a guest can change them, for a `vm` context made later. */

const { getOwnPropertyDescriptors } = Object;

export const realmGlobals: Readonly<Record<string, PropertyDescriptor>> =
  getOwnPropertyDescriptors(globalThis);

const members = (value: object) => getOwnPropertyDescriptors(value);
/** What a context gets copies of. */
export const realmMembers: Readonly<Record<string, Record<string, PropertyDescriptor>>> = {
  JSON: members(JSON),
  Math: members(Math),
  Intl: members(Intl),
  Atomics: members(Atomics),
  Reflect: members(Reflect),
  Date: members(Date),
  datePrototype: members(Date.prototype),
};
