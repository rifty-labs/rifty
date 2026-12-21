import { type SafeMapLike, primordials } from '../primordials/node-primordials.ts';

type Invoke = (run: () => void) => void;
let owners: SafeMapLike<object, Invoke | undefined> | undefined;

/** Root output pipes keep the realm scheduler. Nested pipes also bind a receiver. */
export function bindChildPipeCallback(stream: object, invoke: Invoke | undefined): void {
  owners ??= new primordials.SafeWeakMap<object, Invoke | undefined>();
  owners.set(stream, invoke);
}

export function pipeTask(stream: object, run: () => void): () => void {
  const invoke = owners?.get(stream);
  return invoke === undefined ? run : () => invoke(run);
}

export function queuePipeTask(
  stream: object,
  enqueue: (run: () => void) => void,
  run: () => void,
): void {
  enqueue(pipeTask(stream, run));
}

export const isChildPipe = (stream: object): boolean => owners?.has(stream) === true;
