import type { OpfsFsSync } from '@riftydev/vfs';

/** Setup joins native settlement before judging a deliberately short report budget. */
export async function settleOpfsSetup(fs: OpfsFsSync): Promise<void> {
  await fs.fence();
  const report = await fs.flush();
  if (report.total) throw new Error(`OPFS setup unclean: ${JSON.stringify(report.failures)}`);
}

/** `ioReportTimeoutMs` is also the writer-admission deadline: time stands while an open that must
 * succeed waits for its native handle, and the short bound judges only what follows. */
export async function openPastDeadline<T>(
  ioReportTimeoutMs: number,
  open: (ioReportTimeoutMs: number) => Promise<T>,
): Promise<T> {
  const { now } = performance;
  const arm = globalThis.setTimeout;
  const start = performance.now();
  performance.now = () => start;
  globalThis.setTimeout = ((fire: () => void, ms?: number) =>
    ms === ioReportTimeoutMs ? 0 : arm(fire, ms)) as typeof globalThis.setTimeout;
  try {
    return await open(ioReportTimeoutMs);
  } finally {
    performance.now = now;
    globalThis.setTimeout = arm;
  }
}
