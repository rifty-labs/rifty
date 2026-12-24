/**
 * The lock of what is in `node_modules`: npm's record of the tree, else package-lock.json. After
 * `npm ci` only the record names what stands in for which package (ADR-0665).
 */
export function readInstalledLock(
  root: string,
  read: (path: string) => Uint8Array | null,
): Uint8Array | null {
  return read(`${root}/node_modules/.package-lock.json`) ?? read(`${root}/package-lock.json`);
}
