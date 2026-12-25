/// <reference lib="webworker" />
/**
 * A guest burst over the real OPFS replica that spans two batches behind one
 * `flush({ onProgress })` (ADR-0359 over ADR-0643): see
 * replica-flush-progress.spec.ts.
 */
import type { FlushProgressSnapshot } from '@riftydev/vfs';
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';
import { settleOpfsSetup } from './opfs-setup.ts';

declare const self: DedicatedWorkerGlobalScope;

const PIECE = 256 * 1024;
/** 64 pieces = the 16 MiB capture cap. */
const BURST = 64;
const TAIL = 16;

self.onmessage = async ({ data }: MessageEvent<{ readonly namespace: string }>) => {
  try {
    const origin = await navigator.storage.getDirectory();
    await origin.removeEntry(data.namespace, { recursive: true }).catch(() => {});
    const root = await origin.getDirectoryHandle(data.namespace, { create: true });
    const { fsSync: fs } = await installOpfsFs(root, { layout: 'replica' });
    // A batch just landed: the burst below falls inside its spacing.
    fs.writeFileSync('/seed', new Uint8Array([1]));
    await settleOpfsSetup(fs);
    fs.mkdirSync('/burst');
    for (let i = 0; i < BURST; i++) fs.writeFileSync(`/burst/p${i}`, new Uint8Array(PIECE).fill(i));
    // The extraction awaits its next entry: the cap admitted the burst, now in flight.
    await Promise.resolve();
    for (let i = BURST; i < BURST + TAIL; i++)
      fs.writeFileSync(`/burst/p${i}`, new Uint8Array(PIECE).fill(i));
    const snapshots: FlushProgressSnapshot[] = [];
    const report = await fs.flush({ onProgress: (snapshot) => snapshots.push(snapshot) });
    const sizes = fs
      .readdirSync('/burst')
      .map(({ name }) => fs.statSync(`/burst/${name}`).size)
      .filter((size) => size === PIECE).length;
    await origin.removeEntry(data.namespace, { recursive: true }).catch(() => {});
    self.postMessage({ ok: true, result: { snapshots, failures: report.total, sizes } });
  } catch (error) {
    self.postMessage({ ok: false, error: error instanceof Error ? error.stack : String(error) });
  }
};
