/**
 * `node -p <promise>`: Node's `log` reads the promise's state at once; rifty asks for it over a
 * snapshot turn, notes it, and the console prints the promise as any other value.
 */
import { notePromise } from '@riftydev/io/internal';

const PromisePrimordial = Promise;
const { then } = Promise.prototype;
const { resolve } = Promise;
const { apply } = Reflect;
const inspectCustom = Symbol.for('nodejs.util.inspect.custom');

export async function notePromiseState(promise: Promise<unknown>): Promise<void> {
  notePromise(promise, 'pending');
  apply(then, promise, [
    (value: unknown) => notePromise(promise, 'fulfilled', value),
    (reason: unknown) => notePromise(promise, 'rejected', evalReason(reason)),
  ]);
  await apply(resolve, PromisePrimordial, []);
}

/** An error of the `-e`/`-p` program prints its title and the program's own frame, no rifty ones. */
function evalReason(reason: unknown): unknown {
  if (!(reason instanceof Error)) return reason;
  const title = `${reason.name}: ${reason.message}`;
  const stack = reason.stack ?? title;
  const frame = /(?:^|\n)\s+at (?:eval \()?(\[(?:eval|stdin)\]:\d+:\d+)\)?(?:\n|$)/u.exec(stack);
  if (frame === null) return reason;
  const text = `${stack.split('\n', 1)[0] ?? title}\n    at ${frame[1]}`;
  return { [inspectCustom]: () => text };
}
