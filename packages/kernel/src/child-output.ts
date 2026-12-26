import {
  Duplex,
  NotImplementedError,
  type Readable,
  browserGlobals,
  deferTask,
  pipeTask,
} from '@riftydev/io';

/** Node's parent endpoint is a pipe socket. EOF ends the other half, then
 * the handle closes after the stream callbacks for both halves. */
export function createChildOutput(Socket: typeof Duplex = Duplex): Duplex {
  const pipe = new Socket({
    allowHalfOpen: false,
    emitClose: false,
    read() {},
    destroy(error: Error | null, done: (error: Error | null) => void) {
      done(error);
      deferTask(pipeTask(pipe, () => pipe.emit('close')));
    },
  } as ConstructorParameters<typeof Duplex>[0]);
  // Reject before Writable queues bytes. Throwing from _write would leave
  // a write pending forever, blocking both the next refusal and EOF.
  const end = pipe.end;
  const refuse = (): never => {
    throw new NotImplementedError('child_process.output.reverseWrite');
  };
  pipe.write = refuse;
  pipe.end = function (this: Duplex, ...args: unknown[]) {
    if (args[0] != null && typeof args[0] !== 'function') refuse();
    return Reflect.apply(end, this, args);
  } as typeof pipe.end;
  return pipe;
}

/**
 * A listener that throws gets its own uncaught error. What follows goes on: the rest of the output,
 * its end, the reply to a thread that writes.
 */
export function showOutput(pipe: Readable, bytes: Uint8Array): void {
  try {
    pipe.push(bytes);
  } catch (error) {
    browserGlobals().reportError(error);
  }
}
