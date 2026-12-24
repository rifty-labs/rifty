/**
 * The lock of what is in `node_modules`: npm's record of the tree, else package-lock.json, which
 * after `npm ci` is as the project has it, made by npm or on another host (ADR-0665).
 */
export function readInstalledLock(
  root: string,
  read: (path: string) => Uint8Array | null,
): Uint8Array | null {
  return read(`${root}/node_modules/.package-lock.json`) ?? read(`${root}/package-lock.json`);
}
