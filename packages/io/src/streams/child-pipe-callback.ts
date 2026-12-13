import { type SafeMapLike, primordials } from '../primordials/node-primordials.ts';

type Invoke = (run: () => void) => void;
let owners: SafeMapLike<object, Invoke> | undefined;

/** Host binding for a nested logical child's pipes. Never consult guest properties. */
export function bindChildPipeCallback(stream: object, invoke: Invoke): void {
  owners ??= new primordials.SafeWeakMap<object, Invoke>();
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
