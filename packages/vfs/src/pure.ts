/**
 * `@riftydev/vfs/internal/pure` — the stateless helpers, no backend. Unstable like `/internal`.
 *
 * For code a host page loads eagerly. The `.` entry links the backends: under esbuild, a page that
 * also loads them on demand gets them eagerly through it (it splits by file).
 */
export { armTimer } from './arm-timer.ts';
export { dirname, normalizePath } from './path.ts';
export { type VfsStorageOptions, captureVfsStorageOptions } from './storage-options.ts';
