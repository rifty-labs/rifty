/// <reference lib="webworker" />
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';

declare const self: DedicatedWorkerGlobalScope;

/** Runs `target` once, `height` frames above the end of the stack. */
function atHeight(height: number, target: () => void): void {
  const down = (): number => {
    let below: number;
    try {
      below = down() + 1;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return 0;
    }
    if (below === height) target();
    return below;
  };
  down();
}
atHeight(-1, () => {}); // warm: only the store's code stays not run

async function run(namespace: string) {
  const unhandled: string[] = [];
  self.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    unhandled.push(String((event.reason as Error)?.message ?? event.reason));
  });
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(namespace, {
    create: true,
  });
  const install = async () => (await installOpfsFs(root, { layout: 'replica' })).fsSync;
  const fs = await install();
  const idle = () => (fs as unknown as { scheduler: { idle: boolean } }).scheduler.idle;
  const bytes = new Uint8Array([7]);
  // The first call of the store, one frame higher each time, its error caught, until a save is queued.
  let height = 1;
  for (; height < 5_000 && idle(); height++)
    atHeight(height, () => {
      try {
        fs.writeFileSync('/x', bytes);
      } catch {}
    });
  // Its save's promise got no executor: `fence()` rejects with a `RangeError`, no other path does.
  const fenced = idle()
    ? 'no save queued'
    : await fs.fence().then(
        () => 'resolves',
        (error: unknown) => `rejects with ${(error as Error).name}`,
      );
  fs.writeFileSync('/later', bytes);
  let timer = 0;
  const flushed = await Promise.race([
    fs.flush().then(({ total }) => `${total} failures`),
    new Promise<string>((resolve) => {
      timer = self.setTimeout(resolve, 1_000, 'no answer in 1 s');
    }),
  ]);
  self.clearTimeout(timer);
  fs.closeAll();
  let saved: string[] | string;
  try {
    const reopened = await install();
    saved = ['/x', '/later'].filter((path) => reopened.existsSync(path));
    reopened.closeAll();
  } catch (error) {
    saved = `not opened again: ${(error as Error).message}`;
  }
  return { height: height - 1, fenced, flushed, saved, unhandled };
}

self.onmessage = ({ data }: MessageEvent<{ namespace: string }>) => {
  run(data.namespace).then(
    (result) => self.postMessage({ result }),
    (error) => self.postMessage({ error: String((error as Error)?.stack ?? error) }),
  );
};
