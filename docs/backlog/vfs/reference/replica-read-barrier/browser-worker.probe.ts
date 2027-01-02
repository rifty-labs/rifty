/// <reference lib="webworker" />
// The Worker of `browser.probe.ts` (copied to tests/browser-unit/fixtures/e03-probe-worker.ts to run).
import { asyncVfs, initBackend, syncMirror, syncStore } from '@riftydev/vfs';

declare const self: DedicatedWorkerGlobalScope;
self.onmessage = async ({
  data,
}: MessageEvent<{ readonly namespace: string; readonly n: number }>) => {
  try {
    const origin = await navigator.storage.getDirectory();
    await origin.removeEntry(data.namespace, { recursive: true }).catch(() => {});
    await initBackend({ persistence: 'required', namespace: data.namespace });
    const view = asyncVfs();
    const store = syncStore() as { flush(): Promise<unknown> };
    if (!view) throw new Error('no async view');
    const fs = syncMirror();
    fs.mkdirSync('/p', { recursive: true });
    await store.flush();
    const one = new TextEncoder().encode('x');
    for (let i = 0; i < data.n; i++) fs.writeFileSync(`/p/f${i}`, one);
    const t0 = performance.now();
    const reads: Promise<boolean>[] = [];
    for (let i = 0; i < data.n; i++) reads.push(view.exists(`/p/f${i}`));
    const submit = performance.now() - t0;
    self.postMessage({ progress: `submitted ${data.n} in ${submit.toFixed(0)} ms` });
    const found = (await Promise.all(reads)).filter(Boolean).length;
    await store.flush();
    self.postMessage({
      ok: true,
      result: {
        n: data.n,
        submitMs: Math.round(submit),
        totalMs: Math.round(performance.now() - t0),
        found,
      },
    });
  } catch (error) {
    self.postMessage({ ok: false, error: String((error as Error)?.stack ?? error) });
  }
};
