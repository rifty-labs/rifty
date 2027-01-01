/** Shared by the replica's cost and identity tests. */

/** Seeded: a failing script replays from its seed. */
export function seeded(seed: number) {
  let s = Math.imul(seed, 0x9e3779b1) >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 2 ** 32;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
  };
}

/** What is done with Maps and Sets until `stop`: calls of their methods and steps of their iterators. */
function counting(): { stop(): number } {
  let steps = 0;
  const restore: (() => void)[] = [];
  const count = (owner: object, keys: readonly PropertyKey[]) => {
    for (const key of keys) {
      const own = Object.getOwnPropertyDescriptor(owner, key) as PropertyDescriptor;
      const native = own.value as (...args: unknown[]) => unknown;
      Object.defineProperty(owner, key, {
        ...own,
        value(this: unknown, ...args: unknown[]) {
          steps++;
          return Reflect.apply(native, this, args);
        },
      });
      restore.push(() => Object.defineProperty(owner, key, own));
    }
  };
  count(Map.prototype, ['get', 'has', 'set', 'delete', 'forEach']);
  count(Set.prototype, ['has', 'add', 'delete', 'forEach']);
  count(Object.getPrototypeOf(new Map().keys()), ['next']);
  count(Object.getPrototypeOf(new Set().keys()), ['next']);
  return {
    stop() {
      for (const undo of restore) undo();
      return steps;
    },
  };
}

export function collectionWork(run: () => void): number {
  const counter = counting();
  try {
    run();
  } finally {
    counter.stop();
  }
  return counter.stop();
}

/** {@link collectionWork} of a call that ends later. */
export async function collectionWorkUntil(run: () => Promise<unknown>): Promise<number> {
  const counter = counting();
  try {
    await run();
  } finally {
    counter.stop();
  }
  return counter.stop();
}
