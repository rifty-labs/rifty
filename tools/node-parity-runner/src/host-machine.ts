/**
 * What this harness host gives a guest beyond the VFS (ADR-0595): its `/bin/sh` is the rifty
 * shell, and as a Node host its engine's heap reading is `node:v8`'s and the room of its store the
 * real disk's (AGENTS §Fidelity, OS readings). Returns the undo.
 */
import { statfsSync } from 'node:fs';
import { getHeapStatistics } from 'node:v8';
import {
  installChildCommandExecutor,
  installEngineHeapStatistics,
  installEngineMemoryUsage,
  installRuntimeJsFsHandlers,
} from '@riftydev/runtime-js';
import { syncMirror } from '@riftydev/vfs';
import { setStoreSpace } from '@riftydev/vfs/internal';
import {
  getKernelDispatcher,
  globalProcessManager,
  readRootProcessSnapshot,
} from '../../../packages/kernel/src/index.ts';
import { createShellChildCommands } from '../../../packages/shell/src/child-commands.ts';

export function installHarnessHostMachine(): () => void {
  installChildCommandExecutor(
    createShellChildCommands({
      processes: {
        list: readRootProcessSnapshot,
        signal: (pid, signal) => globalProcessManager.signal(pid, signal),
      },
    }),
  );
  installEngineHeapStatistics(() => ({ ...getHeapStatistics() }));
  const { memoryUsage } = process;
  installEngineMemoryUsage(() => memoryUsage());
  setStoreSpace(() => {
    const { bsize, blocks, bavail } = statfsSync('/');
    return { quota: blocks * bsize, usage: (blocks - bavail) * bsize };
  });
  return () => {
    installEngineHeapStatistics(null);
    installEngineMemoryUsage(null);
    setStoreSpace(null);
    installChildCommandExecutor(null);
  };
}

/** As the Workbench owner: a `node -e` child's launch is remote-FS, reading this realm's store over sync RPC. */
export function serveStoreToEvalChildren(): void {
  installRuntimeJsFsHandlers(getKernelDispatcher(), syncMirror);
}

/** A physical Worker's launch kind per case kind; a child_process child is `node <file>` or `node -e/-p`. */
export function isExpectedLaunch(
  caseKind: string | undefined,
  launch: Record<string, unknown> | undefined,
): launch is Record<string, unknown> {
  const kinds =
    caseKind === 'child-worker'
      ? ['program', 'eval']
      : caseKind === 'node-cli-eval'
        ? ['eval']
        : ['worker-thread'];
  return launch !== undefined && kinds.includes(String(launch.kind));
}
