import { NotImplementedError } from '@riftydev/io';
import { getKernelWorkerUrl, isSabIpcSupported } from '@riftydev/kernel';
import { groupHooks, kernelWorkers } from '../internal/group-hooks.ts';
import type { KernelWorkers } from './kernel-workers.ts';

/**
 * What blocks on a child here; `undefined` in a realm that starts no kernel Workers. A published sync
 * API proves nothing: a child without isolation has one over its Service Worker.
 */
export function syncKernelWorkers(): KernelWorkers | undefined {
  return isSabIpcSupported() && getKernelWorkerUrl() !== null
    ? kernelWorkers()
    : groupHooks.kernelWorkers;
}

/** `execSync` in a realm that cannot block on a child. */
export function execSyncUnavailable(): NotImplementedError {
  return new NotImplementedError(
    'child_process.execSync',
    'requires SharedArrayBuffer + cross-origin isolation (COOP/COEP) and a SAB-capable kernel Worker realm. ' +
      'Check the page is `crossOriginIsolated === true`, `isSabIpcSupported()` is true, and that the host called ' +
      '`setKernelWorkerUrl(...)` so kernel-spawned Workers can resolve. The previous in-realm fallback was a ' +
      'silent stub (CLAUDE.md "no silent stubs" / 2026-05-27 audit item #2).',
  );
}
