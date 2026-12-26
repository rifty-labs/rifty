import { describe, expect, it } from 'vitest';
import { always, chain, later, loop, onLater } from './maybe-sync.ts';

/** A thenable that is not a native Promise; Promise adoption calls `then` a turn later, so the outcome waits for it. */
function foreignThenable<T>() {
  let outcome: [boolean, unknown] | undefined;
  let settle: ((ok: boolean, value: unknown) => void) | undefined;
  const thenable = {
    then(onOk: (value: T) => unknown, onErr?: (error: unknown) => unknown) {
      settle = (ok, value) => (ok ? onOk(value as T) : onErr?.(value));
      if (outcome !== undefined) settle(...outcome);
    },
  };
  const finish = (ok: boolean, value: unknown) => {
    outcome = [ok, value];
    settle?.(ok, value);
  };
  return {
    thenable: thenable as PromiseLike<T>,
    resolve: (value: T) => finish(true, value),
    reject: (error: unknown) => finish(false, error),
  };
}

describe('maybe-sync helpers (ADR-0667)', () => {
  it('answers in this turn when the work does', () => {
    expect(
      chain(
        () => 1,
        (value) => value + 1,
      ),
    ).toBe(2);
  });

  it('a throw inside ok is the result throw now, and its rejection later; err never sees it', async () => {
    const failure = new Error('ok failed');
    const seen: unknown[] = [];
    const ok = (): never => {
      throw failure;
    };
    const err = (error: unknown) => {
      seen.push(error);
      return 'recovered';
    };
    expect(() => chain(() => 1, ok, err)).toThrow(failure);
    const later = chain(() => Promise.resolve(1), ok, err);
    expect(later).toBeInstanceOf(Promise);
    await expect(later).rejects.toBe(failure);
    expect(seen).toEqual([]);
  });

  it('a throw inside err replaces the failure: thrown now, rejected later', async () => {
    const first = new Error('work failed');
    const second = new Error('err failed');
    const err = (): never => {
      throw second;
    };
    expect(() =>
      chain(
        () => {
          throw first;
        },
        () => 'unreached',
        err,
      ),
    ).toThrow(second);
    await expect(
      chain(
        () => Promise.reject(first),
        () => 'unreached',
        err,
      ),
    ).rejects.toBe(second);
  });

  it('adopts a thenable that is not a native Promise, from work and from ok', async () => {
    const work = foreignThenable<number>();
    const viaWork = chain(
      () => work.thenable,
      (value) => value * 2,
    );
    expect(viaWork).toBeInstanceOf(Promise);
    work.resolve(21);
    await expect(viaWork).resolves.toBe(42);

    const fromOk = foreignThenable<string>();
    const viaOk = chain(
      () => 1,
      () => fromOk.thenable,
    );
    expect(viaOk).toBeInstanceOf(Promise);
    fromOk.reject(new Error('foreign rejection'));
    await expect(viaOk).rejects.toThrow('foreign rejection');
  });

  it('a rejection after a sync prefix reaches err once, after the prefix ran in this turn', async () => {
    const order: string[] = [];
    const failure = new Error('late');
    const result = chain(
      () => {
        order.push('prefix');
        return Promise.reject(failure);
      },
      () => {
        order.push('ok');
      },
      (error) => {
        order.push('err');
        throw error;
      },
    );
    expect(order).toEqual(['prefix']);
    await expect(result).rejects.toBe(failure);
    expect(order).toEqual(['prefix', 'err']);
  });

  it('always runs final once however the work ends, and a throw of final replaces the outcome', async () => {
    const finals: string[] = [];
    expect(
      always(
        () => 'value',
        () => finals.push('sync'),
      ),
    ).toBe('value');
    await expect(
      always(
        () => Promise.reject(new Error('x')),
        () => finals.push('async'),
      ),
    ).rejects.toThrow('x');
    const replaced = new Error('final failed');
    expect(() =>
      always(
        () => 'value',
        () => {
          throw replaced;
        },
      ),
    ).toThrow(replaced);
    expect(finals).toEqual(['sync', 'async']);
  });

  it('loop runs steps in this turn until one answers later, then asks next as that step settles', async () => {
    const steps = [() => undefined, () => Promise.resolve(), () => undefined];
    let asked = 0;
    const ran = loop(() => {
      asked += 1;
      return steps.shift();
    });
    expect(asked).toBe(2);
    expect(ran).toBeInstanceOf(Promise);
    await ran;
    expect(asked).toBe(4);
    expect(loop(() => undefined)).toBeUndefined();
  });

  it('onLater hands only a later answer to pending, and passes a throw now through', async () => {
    const seen: Promise<number>[] = [];
    expect(
      onLater(
        () => 1,
        (answer) => seen.push(answer),
      ),
    ).toBe(1);
    expect(seen).toEqual([]);
    const answer = onLater(
      () => Promise.resolve(2),
      (pending) => seen.push(pending),
    );
    expect(seen).toEqual([answer]);
    await expect(answer).resolves.toBe(2);
    const failure = new Error('now');
    expect(() =>
      onLater(
        () => {
          throw failure;
        },
        (pending) => seen.push(pending),
      ),
    ).toThrow(failure);
    expect(seen).toHaveLength(1);
  });

  it('later starts the work now and turns its throw into a rejection', async () => {
    const order: string[] = [];
    const failure = new Error('sync throw');
    const promise = later(() => {
      order.push('ran');
      throw failure;
    });
    expect(order).toEqual(['ran']);
    await expect(promise).rejects.toBe(failure);
  });
});
