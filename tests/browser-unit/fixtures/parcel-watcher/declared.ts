/**
 * Where rifty's binding of `@parcel/watcher` tells of a step otherwise than its Linux build (compat
 * `incompatible-packages.md`): it sees the tree before and after, not the calls between.
 */
export const DECLARED = {
  // Natively `create a.js`: nothing told of a file moved onto it but its new name.
  'atomic save': ['update a.js'],
  'rename onto a file': ['delete d/f.js', 'update a.js'],
  // Natively `d2` alone, or `update d2/x` too: whether its watch was there in time.
  'mkdir and a file at once': ['create d2', 'create d2/x'],
  // Natively `delete d`, `create k`.
  'rename a directory': [
    'create k',
    'create k/e',
    'create k/e/deep.js',
    'create k/f.js',
    'delete d',
    'delete d/e',
    'delete d/e/deep.js',
    'delete d/f.js',
  ],
} as const;
