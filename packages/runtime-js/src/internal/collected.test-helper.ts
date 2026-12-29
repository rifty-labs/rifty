import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

setFlagsFromString('--expose-gc');
export const collect = runInNewContext('gc') as () => void;

/**
 * How many of `refs` are never collected. The first collection promises nothing: the engine's optimizer holds
 * the function it is compiling, and with it what its last call held, until it is done. A number, not the
 * objects: a failed `expect` keeps what it was given (docs/process/traps.md, collected-not-at-once).
 */
export async function kept(refs: readonly WeakRef<object>[]): Promise<number> {
  const left = () => refs.filter((ref) => ref.deref()).length;
  for (let i = 0; i < 200 && left() > 0; i++) {
    // `deref` keeps its object until the job ends.
    await new Promise((resolve) => setTimeout(resolve, 10));
    collect();
  }
  return left();
}
