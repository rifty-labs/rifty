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
const HEIGHTS = 120;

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
  let silent = 0;
  for (let height = 1; height <= HEIGHTS; height += 1)
    for (const slots of SLOTS) {
      const path = `/h${height}-${slots.length}`;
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
      if (!(error instanceof RangeError) || !String(error.stack).includes('OpfsDrainScheduler.'))
        continue; // a throw before the drain: backlog vfs/opfs-stack-end-memory-ahead
      thrown.push(path);
      await fs.flush(); // settles, whatever it reports: a stuck drain ends the test here
    }
  write('/last');
  const { total } = await fs.flush();
  const live = thrown.filter((path) => fs.existsSync(path));
  await fs.fence();
  fs.closeAll();
  const { fsSync: reopened } = await installOpfsFs(root, { layout: 'replica' });
  for (const path of live) if (!reopened.existsSync(path)) silent += 1;
  const last = reopened.existsSync('/last');
  reopened.closeAll();
  return { thrown: thrown.length, live: live.length, total, silent, last, unhandled };
}

self.onmessage = ({ data }: MessageEvent<string>) => {
  run(data).then(
    (result) => self.postMessage({ result }),
    (error) => self.postMessage({ error: String((error as Error)?.stack ?? error) }),
  );
};
