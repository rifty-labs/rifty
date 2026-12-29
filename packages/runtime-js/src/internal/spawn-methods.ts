/** The two methods every child of a program starts through; a program may replace them (nyc). */

/**
 * `process.binding('spawn_sync')`: `spawnSync`, `execSync` and `execFileSync` start through its `spawn`.
 * `child_process-spawn-sync.ts` gives it.
 */
export const spawnSyncBinding = {} as { spawn(options: object): object };

const own: [owner: object, spawn: PropertyDescriptor][] = [];
const { assign, getOwnPropertyDescriptor } = Object;
const { defineProperty } = Reflect;

/** `method`: named by its key, which a bundler keeps. */
export function giveSpawnMethod(owner: object, method: { spawn(options: never): unknown }): void {
  assign(owner, method);
  own.push([owner, getOwnPropertyDescriptor(owner, 'spawn') as PropertyDescriptor]);
}

/** The next program of a reused realm has them as a fresh process, but for one locked, or `replaced` and locked. */
export function returnSpawnMethods(): 'locked' | 'replaced' | undefined {
  let left: 'locked' | 'replaced' | undefined;
  for (const [owner, spawn] of own) {
    if (defineProperty(owner, 'spawn', spawn)) continue;
    // Sealed, it takes the value alone; frozen, it is left as it is.
    if (!defineProperty(owner, 'spawn', { value: spawn.value })) left = 'replaced';
    left ??= 'locked';
  }
  return left;
}
