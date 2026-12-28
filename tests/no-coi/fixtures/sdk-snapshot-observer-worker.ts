/// <reference lib="webworker" />
import { OpfsFsSync } from '@riftydev/vfs';
declare const self: DedicatedWorkerGlobalScope;
const nativeFlush = OpfsFsSync.prototype.flush;
OpfsFsSync.prototype.flush = async function (options) {
  const counts: { persisted: number; total: number }[] = [];
  const report = await nativeFlush.call(this, {
    ...options,
    onProgress(count) {
      counts.push(count);
      options?.onProgress?.(count);
    },
  });
  self.postMessage({ type: 'native-flush-receipt', counts, failed: report.total });
  return report;
};
await import('@riftydev/workbench/no-coi-toolchain-worker');
