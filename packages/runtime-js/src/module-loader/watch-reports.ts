import type { FsSync } from '@riftydev/vfs';
import { dirname } from '@riftydev/vfs/internal';
import { watchModeFromFile } from '../builtins/watch-mode/from-file.ts';
import type { ModuleReports, ReportedLoader } from '../builtins/watch-mode/module-reports.ts';
import { nodeStartupOptions } from '../internal/node-startup-options.ts';
import { moduleLookupPaths } from './cjs.ts';
import { moduleUrl } from './module-url.ts';

type Send = Parameters<ReturnType<typeof watchModeFromFile>['reportModules']>[1];

/** Wraps `deps` and `resolver` of a loader whose process was started to report its modules, else undefined. */
export function moduleReports(
  loader: Pick<ReportedLoader, 'deps' | 'resolver' | 'extensions'>,
  vfs: FsSync,
  loadBuiltin: (id: string) => Record<string, unknown>,
): ModuleReports | undefined {
  const { reportsModules } = nodeStartupOptions();
  if (reportsModules === undefined) return undefined;
  const { process } = globalThis as unknown as { process: { send?: Send } };
  if (reportsModules === 'process' && process.send === undefined) return undefined;
  const send: Send =
    reportsModules === 'process'
      ? (message) => process.send?.(message)
      : (message) =>
          (loadBuiltin('node:worker_threads').parentPort as { postMessage: Send }).postMessage(
            message,
          );
  const own: ReportedLoader = {
    ...loader,
    urlOf: moduleUrl,
    dirname,
    lookups: (directory) =>
      moduleLookupPaths(`${directory}/_`).filter((path) => vfs.statSyncOrNull(path)?.isDirectory),
  };
  return watchModeFromFile().reportModules(own, send, reportsModules === 'process');
}
