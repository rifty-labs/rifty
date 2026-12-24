import { type SafeMapLike, primordials } from '../primordials/node-primordials.ts';
import { bindFrame } from '../util/async-context.ts';

type Invoke = (run: () => void) => void;
let owners: SafeMapLike<object, Invoke | undefined> | undefined;

/**
 * Root output pipes keep the realm scheduler. Nested pipes also bind a receiver. What a pipe
 * reports runs in the async context it was bound in: the child's.
 */
export function bindChildPipeCallback(stream: object, invoke: Invoke | undefined): void {
  owners ??= new primordials.SafeWeakMap<object, Invoke | undefined>();
  const inChild = bindFrame((run: () => void) => run());
  owners.set(stream, invoke && ((run) => invoke(() => inChild(run))));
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
