import { validateGuestMaxCpus } from '@riftydev/io/internal/primitives';
import { type VfsStorageOptions, captureVfsStorageOptions } from '@riftydev/vfs/internal/pure';
import type { VmEngineName } from '../protocol.ts';
import { vmEngineFromWorkerName, vmEngineWorkerName } from './worker-vm-engine.ts';

const CONFIG_PREFIX = 'rifty-worker-config=';
export const DEFAULT_STARTUP_TIMEOUT_MS = 10_000;

export interface RuntimeStartupOptions {
  readonly vmEngine?: VmEngineName;
  readonly storage?: VfsStorageOptions;
  readonly startupTimeoutMs?: number;
  /** The guest's CPU cap (ADR-0629); the no-COI toolchain refuses it. Absent: the default. */
  readonly maxCpus?: number;
}

export function validateStartupTimeoutMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 2_147_483_647)
    throw new RangeError('startupTimeoutMs must be an integer from 1 through 2147483647');
  return value;
}

/** Capture once before effects; restart uses this same configuration. */
export function captureRuntimeStartupOptions(
  options: RuntimeStartupOptions,
): RuntimeStartupOptions {
  const vmEngine = options.vmEngine;
  vmEngineWorkerName(vmEngine);
  const storage = captureVfsStorageOptions(options.storage);
  const startupTimeoutMs = validateStartupTimeoutMs(
    options.startupTimeoutMs === undefined ? DEFAULT_STARTUP_TIMEOUT_MS : options.startupTimeoutMs,
  );
  const maxCpus =
    options.maxCpus === undefined ? undefined : validateGuestMaxCpus(options.maxCpus, 'maxCpus');
  return Object.freeze({
    ...(vmEngine === undefined ? {} : { vmEngine }),
    ...(maxCpus === undefined ? {} : { maxCpus }),
    ...(storage === undefined ? {} : { storage }),
    startupTimeoutMs,
  });
}

export function runtimeWorkerName(options: RuntimeStartupOptions): string | undefined {
  const { vmEngine, storage, maxCpus } = options;
  if (storage === undefined && maxCpus === undefined) return vmEngineWorkerName(vmEngine);
  return CONFIG_PREFIX + JSON.stringify({ vmEngine, storage, maxCpus });
}

export function runtimeWorkerOptionsFromName(name: string): RuntimeStartupOptions {
  if (!name.startsWith(CONFIG_PREFIX)) return { vmEngine: vmEngineFromWorkerName(name) };
  return captureRuntimeStartupOptions(JSON.parse(name.slice(CONFIG_PREFIX.length)));
}
