/** Only nested same-realm child pipes have this own, fixed delivery hook.
 * Keep synchronous stream calls and the choice of scheduler untouched. */
const pipeCallback = Symbol.for('rifty.io.child-pipe-callback');
const descriptor = Object.getOwnPropertyDescriptor;

export function pipeTask(stream: object, run: () => void): () => void {
  const invoke = descriptor(stream, pipeCallback)?.value as ((fn: () => void) => void) | undefined;
  return invoke === undefined ? run : () => invoke(run);
}

export function queuePipeTask(
  stream: object,
  enqueue: (run: () => void) => void,
  run: () => void,
): void {
  enqueue(pipeTask(stream, run));
}
