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

/** The next program of a reused realm has them as a fresh process; false: one is locked. */
export function returnSpawnMethods(): boolean {
  let returned = true;
  for (const [owner, spawn] of own) returned = defineProperty(owner, 'spawn', spawn) && returned;
  return returned;
}
