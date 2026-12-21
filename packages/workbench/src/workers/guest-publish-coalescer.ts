import { isAbsolute, normalizePath } from '@riftydev/vfs/internal';
import type { HostCommitRequest, OwnerVfsDurabilityReceipt } from '../glue/owner-vfs-protocol.ts';
import type { OwnerVfsAuthority } from './owner-vfs-authority.ts';

export function isThenable(v: unknown): v is PromiseLike<unknown> {
  return (
    v !== null &&
    (typeof v === 'object' || typeof v === 'function') &&
    typeof (v as { then?: unknown }).then === 'function'
  );
}

export function errorFrom(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function assertProjectRoot(options: {
  readonly projectRoot: string;
  readonly authority: OwnerVfsAuthority;
  readonly durability: OwnerVfsDurabilityReceipt['durability'];
}): string {
  const root = options.projectRoot;
  if (
    typeof root !== 'string' ||
    root === '/' ||
    !isAbsolute(root) ||
    root.includes('\0') ||
    normalizePath(root) !== root ||
    options.authority.statSyncOrNull(root)?.isDirectory !== true
  ) {
    throw new TypeError('Workbench Project VFS root must be an existing canonical directory');
  }
  if (options.durability !== 'durable' && options.durability !== 'ephemeral') {
    throw new TypeError('Workbench Project VFS durability is invalid');
  }
  return root;
}

export function assertProjectPath(projectRoot: string, path: string, allowRoot: boolean): void {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    path.includes('\0') ||
    normalizePath(path) !== path ||
    (path !== projectRoot && !path.startsWith(`${projectRoot}/`)) ||
    (!allowRoot && path === projectRoot)
  ) {
    throw new TypeError('Project VFS path is outside the active project');
  }
}

export function commitPaths(request: HostCommitRequest): readonly string[] {
  return request.kind === 'rename' ? [request.sourcePath, request.targetPath] : [request.path];
}

export function readError(error: unknown): { readonly name: string; readonly message: string } {
  const failure = errorFrom(error);
  return {
    name: failure.name.length > 0 ? failure.name : 'Error',
    message: failure.message,
  };
}

/**
 * Coalesces guest VFS page publications during write bursts while preserving immediate flush
 * on explicit barriers (PTY exit, host commit, consistent read, close).
 */
export interface GuestPublishCoalescer {
  readonly enabled: boolean;
  schedule(): void;
  cancel(): void;
  isScheduled(): boolean;
  waitForFlush(): Promise<void>;
}

const MAX_WAIT_MS = 2500;

export function createGuestPublishCoalescer(
  coalesceMs: number,
  onFlush: () => void,
): GuestPublishCoalescer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstAt = 0;
  let waiters: Array<() => void> = [];

  const wake = (): void => {
    if (waiters.length === 0) return;
    const list = waiters;
    waiters = [];
    for (const resolve of list) resolve();
  };

  const fire = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    firstAt = 0;
    onFlush();
    wake();
  };

  return {
    enabled: coalesceMs > 0,
    schedule(): void {
      if (coalesceMs <= 0) return;
      const now = performance.now();
      if (firstAt === 0) firstAt = now;
      if (now - firstAt >= MAX_WAIT_MS) {
        fire();
        return;
      }
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(fire, coalesceMs);
    },
    cancel(): void {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      firstAt = 0;
      wake();
    },
    isScheduled: () => timer !== null,
    waitForFlush(): Promise<void> {
      if (timer === null) return Promise.resolve();
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
      });
    },
  };
}

export async function awaitThenableAfter<T>(raw: PromiseLike<T>, after: () => void): Promise<T> {
  try {
    return await raw;
  } finally {
    after();
  }
}
