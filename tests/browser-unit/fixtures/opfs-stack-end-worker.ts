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

/** Left as on `main` (backlog vfs/opfs-stack-end-memory-ahead): the executor of a drain's promise did not fit. */
const leftByMain = (reason: unknown) =>
  reason instanceof RangeError &&
  /OpfsDrainScheduler\.enqueue|resetReporting/.test(
    String(reason.stack).split('\n').slice(1, 4).join(),
  );

async function run(namespace: string, layout: 'replica' | 'files') {
  const unhandled: string[] = [];
  let left = 0;
  self.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    if (leftByMain(event.reason)) left += 1;
    else unhandled.push(String((event.reason as Error)?.stack ?? event.reason));
  });
  Error.stackTraceLimit = 50; // the drain's frame within reach of a throw in a deep callee
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(namespace, {
    create: true,
  });
  const install = async () =>
    (await (layout === 'replica' ? installOpfsFs(root, { layout }) : installOpfsFs(root))).fsSync;
  let fs = await install();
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

  /** Settled in a second: a hang guard. */
  const flushed = () => {
    let timer = 0;
    const hang = new Promise<undefined>((resolve) => {
      timer = self.setTimeout(() => resolve(undefined), 1_000);
    });
    return Promise.race([fs.flush(), hang]).finally(() => clearTimeout(timer));
  };
  const onDisk = (path: string) =>
    root.getFileHandle(path.slice(1)).then(
      () => true,
      () => false,
    );

  let thrown = 0;
  let reported = 0;
  /** `flush()` answers 0 failures, or others, for a write that is in memory and not on the disk. */
  let silent = 0;
  let stopped = 0;
  const written: string[] = [];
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
      thrown += 1;
      const report = await flushed();
      if (report === undefined) {
        // Left as on `main`: this drain never ends. The next trials take a store of their own.
        stopped += 1;
        fs = await install();
        continue;
      }
      if (!fs.existsSync(path)) continue;
      written.push(path);
      if (report.anyFailure?.((failed) => failed === path)) reported += 1;
      else if (layout === 'files' && !(await onDisk(path))) silent += 1;
    }
  }
  write('/last');
  const total = (await fs.flush()).failures.filter(({ path }) => path === '/last').length;
  if (layout === 'files')
    return {
      thrown,
      reported,
      silent,
      stopped,
      total,
      last: await onDisk('/last'),
      unhandled,
      left,
    };
  // The replica: the next write has saved every one of them, and no failure is left.
  const { total: failures } = await fs.flush();
  await fs.fence();
  fs.closeAll();
  const reopened = await install();
  silent = written.filter((path) => !reopened.existsSync(path)).length;
  const last = reopened.existsSync('/last');
  reopened.closeAll();
  return { thrown, reported, silent, stopped, total: failures, last, unhandled, left };
}

self.onmessage = ({ data }: MessageEvent<{ namespace: string; layout: 'replica' | 'files' }>) => {
  run(data.namespace, data.layout).then(
    (result) => self.postMessage({ result }),
    (error) => self.postMessage({ error: String((error as Error)?.stack ?? error) }),
  );
};
