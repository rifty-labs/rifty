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
const SLOTS = Array.from({ length: 17 }, (_, n) => new Array<number>(n).fill(0));
const through = (call: () => void, ..._slots: number[]) => call();
/** Heights past the last throw the sweep goes on. */
const CLEAR = 4;
const MAX_HEIGHT = 5_000;

async function run(namespace: string) {
  const unhandled: string[] = [];
  self.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    unhandled.push(String(event.reason));
  });
  Error.stackTraceLimit = 50; // the drain's frame within reach of a throw in a deep callee
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(namespace, {
    create: true,
  });
  const { fsSync: fs } = await installOpfsFs(root, { layout: 'replica' });
  // Absent on a store that does not count its offers: the stack alone tells there.
  const offered = () =>
    (fs as unknown as { readonly ledger: { readonly offered?: number } }).ledger.offered ?? 0;
  const write = (path: string) => fs.writeFileSync(path, new Uint8Array([7]));
  // Every function runs at the bottom first: a lazy compile at the end of the stack always throws and
  // would hide the calls after it. The later writes gather: their timer is armed.
  for (let index = 0; index < 3; index += 1) {
    write(`/first${index}`);
    write(`/gathers${index}`);
    await fs.flush();
    write(`/spaced${index}`);
  }
  await fs.flush();
  atHeight(-1, () => {});
  for (const slots of SLOTS) through(() => {}, ...slots);

  const thrown: string[] = [];
  let reported = 0;
  let lastThrow = 0;
  for (let height = 1; height <= lastThrow + CLEAR || lastThrow === 0; height += 1) {
    if (height > MAX_HEIGHT) throw new Error(`no end of the throws below ${MAX_HEIGHT} frames`);
    for (const slots of SLOTS) {
      const path = `/h${height}-${slots.length}`;
      const before = offered();
      let error: unknown;
      atHeight(height, () =>
        through(
          () => {
            try {
              write(path);
            } catch (caught) {
              error = caught;
            }
          },
          ...slots,
        ),
      );
      if (!(error instanceof RangeError)) continue;
      lastThrow = height;
      // A throw before the offer: backlog vfs/opfs-stack-end-memory-ahead.
      if (offered() === before && !String(error.stack).includes('OpfsDrainScheduler.')) continue;
      thrown.push(path);
      // Settles: a stuck drain ends the test here.
      if ((await fs.flush()).anyFailure?.((failed) => failed === path)) reported += 1;
    }
  }
  write('/last');
  const report = await fs.flush();
  await fs.fence();
  const live = thrown.filter((path) => fs.existsSync(path));
  fs.closeAll();
  const { fsSync: reopened } = await installOpfsFs(root, { layout: 'replica' });
  const lost = live.filter((path) => !reopened.existsSync(path));
  const silent = lost.filter((path) => !report.anyFailure?.((failed) => failed === path)).length;
  const last = reopened.existsSync('/last');
  reopened.closeAll();
  const { total } = report;
  return { thrown: thrown.length, reported, total, lost: lost.length, silent, last, unhandled };
}

self.onmessage = ({ data }: MessageEvent<string>) => {
  run(data).then(
    (result) => self.postMessage({ result }),
    (error) => self.postMessage({ error: String((error as Error)?.stack ?? error) }),
  );
};
