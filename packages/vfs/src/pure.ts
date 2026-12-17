/**
 * `@riftydev/vfs/internal/pure` — the stateless helpers, no backend. Unstable like `/internal`.
 *
 * For code a host page loads eagerly. The `.` entry links the backends: a page that also loads them
 * on demand gets them eagerly through it, because bundlers split by file.
 */
export { dirname, normalizePath } from './path.ts';
export { type VfsStorageOptions, captureVfsStorageOptions } from './storage-options.ts';
