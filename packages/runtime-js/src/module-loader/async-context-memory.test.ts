/**
 * What the async context notes of a rejection (`async-context.ts`) is let go with the error and the
 * store: a server that handles its rejections does not grow.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext, runInThisContext } from 'node:vm';
import { asyncLocalStorage } from '@riftydev/io/internal';
import { expect, it } from 'vitest';
import { rewriteScript } from './script-rewrite.ts';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;
const als = new (asyncLocalStorage())<object>();
/** As the module loader compiles a program's text. */
const program = runInThisContext(
  rewriteScript(`({
  own: async (error) => { await null; throw error ?? new Error('own'); },
  passed: async (fails) => { await fails(); },
  pattern: async (fails) => { try { await fails(); } catch ({ message }) { return message; } },
  dropped: async (fails) => { try { await fails(); } finally { return; } },
  caught: async (fails) => { try { await fails(); } catch (e) { return e.message; } },
})`).source,
) as Record<
  'own' | 'passed' | 'caught' | 'pattern' | 'dropped',
  (value?: unknown) => Promise<unknown>
>;

const heap = async (): Promise<number> => {
  for (let i = 0; i < 3; i++) {
    gc();
    await new Promise((resolve) => setImmediate(resolve));
  }
  return process.memoryUsage().heapUsed;
};
/**
 * How many are never collected. Not at the first collection: the engine's optimizer holds the function it is
 * compiling, and with it the store of its last call, until it is done.
 */
const kept = async (refs: readonly WeakRef<object>[]): Promise<number> => {
  const left = () => refs.filter((ref) => ref.deref()).length;
  for (let i = 0; i < 200 && left() > 0; i++) {
    // `deref` keeps its object until the job ends.
    await new Promise((resolve) => setTimeout(resolve, 10));
    gc();
  }
  return left();
};
class Own extends Promise<unknown> {}
const shared = new Error('one for all');
const handled: Record<string, () => Promise<unknown>> = {
  'a new error, caught by a reaction': () => program.own().catch(() => {}),
  'an error passed through an async function': () =>
    program.passed(() => program.own()).catch(() => {}),
  'one caught by an async function': () => program.caught(() => program.own()),
  'one error, caught by a pattern': () => program.pattern(() => program.own(shared)),
  'one error, dropped by a finally': () => program.dropped(() => program.own(shared)),
  'one error all the time': () => program.own(shared).catch(() => {}),
  'one error, of a thenable': () =>
    program.caught(() => ({ then: (_: unknown, no: (e: Error) => void) => no(shared) })),
  "one error, of the program's own promise": () => program.caught(() => Own.reject(shared)),
  "Promise's own": () => Promise.all([Promise.reject(new Error('own'))]).catch(() => {}),
};

it.each(Object.entries(handled))(
  '100 000 handled rejections keep nothing: %s',
  async (_, reject) => {
    const many = async (rounds: number): Promise<number> => {
      for (let round = 0; round < rounds; round++)
        await Promise.all(Array.from({ length: 1000 }, (_, id) => als.run({ id }, reject)));
      return heap();
    };
    const before = await many(20);
    const after = await many(100);
    // A note kept for each: 19 MB at least.
    // physical: observed 0.8 MB, margin 6× (linux-x64, WSL2, Node v24.16.0, 2026-12-27)
    expect((after - before) / 1e6).toBeLessThan(5);
  },
);

it('a handled error that is kept holds no store', async () => {
  const errors: Error[] = [];
  const stores: WeakRef<object>[] = [];
  for (let id = 0; id < 3; id++)
    await (async () => {
      const store = { id };
      const error = new Error('kept');
      errors.push(error);
      stores.push(new WeakRef(store));
      await als.run(store, () => program.passed(() => program.own(error)).catch(() => {}));
      // Two rejections, one of them taken twice.
      await als.run(store, () => {
        const twice = program.own(error);
        return Promise.all([program.own(error), twice, twice].map((each) => each.catch(() => {})));
      });
    })();
  expect(await kept(stores)).toBe(0);
  expect(errors).toHaveLength(3);
});

it('neither the error nor its store is held', async () => {
  const refs: WeakRef<object>[] = [];
  await (async () => {
    const store = { id: 1 };
    const error = new Error('gone');
    refs.push(new WeakRef(store), new WeakRef(error));
    await als.run(store, () => program.passed(() => program.own(error)).catch(() => {}));
  })();
  expect(await kept(refs)).toBe(0);
});
