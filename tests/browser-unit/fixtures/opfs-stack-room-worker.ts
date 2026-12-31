/// <reference lib="webworker" />
import { installOpfsFs } from '@riftydev/vfs/internal/opfs';

declare const self: DedicatedWorkerGlobalScope;

export interface RoomCase {
  readonly layout: 'files' | 'replica';
  /** KB of stack left where the call is made. */
  readonly left: number;
  /** Calls made with room before: 0 = the call compiles all it runs. */
  readonly warm: number;
}

const slots = (kb: number) => new Array<number>(kb * 128).fill(0);
const take = () => {};
const fits = (args: readonly number[]) => {
  try {
    Reflect.apply(take, undefined, args);
    return true;
  } catch {
    return false;
  }
};

async function run({ layout, left, warm }: RoomCase) {
  const unhandled: string[] = [];
  self.addEventListener('unhandledrejection', (event) => {
    event.preventDefault();
    unhandled.push(String(event.reason));
  });
  const native = await navigator.storage.getDirectory();
  const root = await native.getDirectoryHandle(`stack-room-${crypto.randomUUID()}`, {
    create: true,
  });
  const install = () =>
    layout === 'replica' ? installOpfsFs(root, { layout }) : installOpfsFs(root);
  const { fsSync: fs } = await install();
  // How many ops the drain has started: private, read only.
  const started = () =>
    (fs as unknown as { scheduler: { readonly activeCount: number } }).scheduler.activeCount;
  /** What would start native work in the call: a per-file op, a replica barrier. */
  const call = (path: string): Promise<unknown> | undefined => {
    if (layout === 'files') return void fs.mkdirSync(path, { recursive: true });
    return fs.fence();
  };
  if (layout === 'replica') fs.writeFileSync('/x', new Uint8Array([7]));
  for (let index = 0; index < warm; index += 1) {
    await call(`/warm${index}`);
    await fs.fence();
    if (layout === 'replica') fs.writeFileSync('/x', new Uint8Array([index % 256]));
  }
  const args = slots(left);
  fits(args);
  let error: unknown;
  let answer: Promise<unknown> | undefined;
  let startedThere = -1;
  started(); // compiled: only the drain's own code may be new near the end
  const down = (): void => {
    if (fits(args)) {
      down();
      return;
    }
    try {
      answer = call('/a/b');
      startedThere = started();
    } catch (caught) {
      error = caught;
    }
  };
  down();
  await answer;
  const { total } = await fs.flush();
  fs.closeAll();
  const { fsSync: reopened } = await install();
  const saved = reopened.existsSync(layout === 'files' ? '/a/b' : '/x');
  reopened.closeAll();
  return { error: error && String(error), startedThere, total, saved, unhandled };
}

self.onmessage = ({ data }: MessageEvent<RoomCase>) => {
  run(data).then(
    (result) => self.postMessage({ result }),
    (error) => self.postMessage({ error: String((error as Error)?.stack ?? error) }),
  );
};
