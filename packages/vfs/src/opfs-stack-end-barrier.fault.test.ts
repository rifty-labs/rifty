/**
 * Fault class: torn-state at the end of the stack (E07; docs/process/rules/fault-classes.md). An op the drain took
 * there, its call thrown nothing, holds `flush()` until its I/O answers: else a flush says 0 failures before the
 * change is on the disk. What breaks it is a reporting promise whose executor did not fit. A file, and so a process,
 * of its own: there are 2–3 such positions of some 13 000 (Node v24.16.0), and which depends on the code's tier.
 */
import { expect, it } from 'vitest';
import { OpfsDrainScheduler } from './opfs-drain-scheduler.ts';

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
/** The drain's clock (the OS boundary): it stands, and arms nothing. */
const INERT = {
  now: () => 0,
  setTimeout: () => 0 as unknown as ReturnType<typeof setTimeout>,
  clearTimeout: () => {},
};

/** Each layout on the code as the one before left it: where a throw lands depends on the tier. */
const PASSES = ['per-file', 'replica', 'per-file', 'replica', 'replica'].flatMap((layout) =>
  [1, 20, 100, 400].map((warm) => ({ layout, warm })),
);

it('a drain that took an op at any distance from the end of the stack holds a barrier until its I/O answers', async () => {
  const never = () => new Promise<void>(() => {});
  const early: string[] = [];
  let taken = 0;
  for (const { layout, warm } of PASSES) {
    const run = layout === 'replica' ? undefined : never;
    const make = () =>
      new OpfsDrainScheduler(
        { onTimeout: () => {} },
        undefined,
        layout === 'replica' ? never : undefined,
        INERT,
      );
    for (let index = 0; index < warm; index += 1) make().enqueue('write', ['/x'], run);
    atHeight(-1, () => {});
    for (const slots of SLOTS) through(() => {}, ...slots);
    for (let height = 1; height < 40; height += 1)
      for (const slots of SLOTS) {
        const drain = make();
        let error: unknown;
        atHeight(height, () =>
          through(
            () => {
              try {
                drain.enqueue('write', ['/x'], run);
              } catch (thrown) {
                error = thrown;
              }
            },
            ...slots,
          ),
        );
        if (error !== undefined) continue; // not taken: the ledger reports it
        taken += 1;
        let settled = false;
        void drain.reportingBarrier().then(() => {
          settled = true;
        });
        for (let turn = 0; turn < 2; turn += 1)
          await new Promise((resolve) => setImmediate(resolve));
        if (settled) early.push(`${layout}, warm ${warm}, height ${height}, slots ${slots.length}`);
      }
  }
  expect(taken).toBeGreaterThan(0);
  expect(early).toEqual([]);
});

it('replica: an enqueue that threw at any distance from the end of the stack stops neither a barrier nor the batch of the next op', async () => {
  const wrong: string[] = [];
  let threw = 0;
  const turns = async (done: () => boolean) => {
    for (let turn = 0; turn < 5 && !done(); turn += 1)
      await new Promise((resolve) => setImmediate(resolve));
    return done();
  };
  for (const warm of [1, 20, 400, 3000, 1, 400]) {
    const make = () => {
      const saved: string[] = [];
      const drain = new OpfsDrainScheduler(
        { onTimeout: () => {} },
        undefined,
        async (ops) => void saved.push(...ops.flatMap(({ paths }) => paths)),
        INERT,
      );
      return { drain, saved };
    };
    for (let index = 0; index < warm; index += 1) make().drain.enqueue('rm', ['/a/b/c']);
    atHeight(-1, () => {});
    for (const slots of SLOTS) through(() => {}, ...slots);
    for (let height = 1; height < 40; height += 1)
      for (const slots of SLOTS) {
        for (const then of ['a barrier', 'the next op']) {
          const { drain, saved } = make();
          let error: unknown;
          atHeight(height, () =>
            through(
              () => {
                try {
                  drain.enqueue('rm', ['/a/b/c']);
                } catch (thrown) {
                  error = thrown;
                }
              },
              ...slots,
            ),
          );
          if (error === undefined) continue;
          threw += 1;
          let settled = false;
          if (then === 'a barrier')
            void drain.reportingBarrier().then(() => {
              settled = true;
            });
          else drain.enqueue('write', ['/after']);
          if (!(await turns(() => settled || saved.includes('/after'))))
            wrong.push(
              `${then} waits for ever; warm ${warm}, height ${height}: ${String(
                (error as Error).stack,
              )
                .split('\n')[1]
                ?.trim()}`,
            );
        }
      }
  }
  expect(threw).toBeGreaterThan(0);
  expect([...new Set(wrong)]).toEqual([]);
});
