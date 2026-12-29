/**
 * Twin preparation's absence, the owner's half (`./internal/no-coi/native-twins-absent-owner`): the
 * `import()` of `no-coi-twins-absent.ts` where the part's would be, `absent` on it as shipped. A module of
 * its own: a set's entry imports it, and one shared with the Node list would be a chunk of its own.
 */
export const nativeTwinsAbsentOwner = Object.assign(() => import('./no-coi-twins-absent.ts'), {
  absent: true,
} as const);
