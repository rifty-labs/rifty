/** The sweep's hands of `opfs-stack-end.fault.test.ts`; run as a program (`COMMIT_ROOM` slots), one sweep on
 * code this process never ran before: V8's first pass through a line needs more stack than the later ones. */
import { setImmediate } from 'node:timers';
import { fileURLToPath } from 'node:url';
import { COMMIT_ROOM, OpfsDrainScheduler } from './opfs-drain-scheduler.ts';

/** Runs `target` once, `height` frames above the end of the stack (it measures itself, whatever the tier). */
export function atHeight(height: number, target: () => void): void {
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

export const SLOTS = Array.from({ length: 17 }, (_, n) => new Array<number>(n).fill(0));
export const through = (call: () => void, ..._slots: number[]) => call();

/** `call` behind a synchronous frame of 16 locals of its own. */
function framed(call: () => Promise<void>): () => Promise<void> {
  const locals = Array.from({ length: 16 }, (_, index) => `v${index}`);
  return new Function(
    'call',
    `return function framed() { let ${locals.map((v, index) => `${v} = ${index}`).join(', ')}; const result = call(); return result; }`,
  )(call);
}

async function main(slots: number): Promise<void> {
  COMMIT_ROOM.length = slots;
  const make = () => ({
    task: framed(async () => {}),
    scheduler: new OpfsDrainScheduler({ onTimeout: () => {} }, undefined, undefined, {
      now: () => 0,
      setTimeout: () => 0 as never,
      clearTimeout: () => {},
    }),
  });
  const settles = ({ scheduler }: ReturnType<typeof make>) =>
    Promise.race([
      scheduler.settledBarrier().then(() => true),
      new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
    ]);
  const first = make();
  first.scheduler.enqueue('write', ['/d/x'], first.task);
  await settles(first);
  atHeight(-1, () => {});
  for (const pad of SLOTS) through(() => {}, ...pad);
  const stuck: string[] = [];
  let thrown = 0;
  for (let height = 1, last = 1; height <= last + 4; height += 1)
    for (const pad of SLOTS) {
      const subject = make();
      let error: unknown;
      atHeight(height, () =>
        through(
          () => {
            try {
              subject.scheduler.enqueue('write', ['/d/x'], subject.task);
            } catch (caught) {
              error = caught;
            }
          },
          ...pad,
        ),
      );
      if (error) {
        last = height;
        thrown += 1;
      }
      if (!(await settles(subject)))
        stuck.push(
          String((error as Error | undefined)?.stack)
            .split('\n')[1]
            ?.trim() ?? 'returned',
        );
    }
  console.log(JSON.stringify({ thrown, stuck }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(Number(process.argv[2]));
