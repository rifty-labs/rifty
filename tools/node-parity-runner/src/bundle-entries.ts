/**
 * Where the Worker bundles' sources are. Its own file: the case Worker's bundle inlines the
 * builder too, and binds only this one to its location.
 */
import { fileURLToPath } from 'node:url';

export const REPO = fileURLToPath(new URL('../../../', import.meta.url));

/** Each Worker the runner starts from a bundle. */
export const BUNDLE_ENTRIES = {
  kernel: fileURLToPath(new URL('./worker-env-kernel-worker.ts', import.meta.url)),
  case: fileURLToPath(new URL('./run-in-rifty-worker.ts', import.meta.url)),
} as const;
