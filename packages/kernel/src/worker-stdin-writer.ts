import { Duplex, type Writable, type WritableOptions, deferTask } from '@riftydev/io';

const HOST_SET_TIMEOUT = /* @__PURE__ */ globalThis.setTimeout.bind(globalThis);

export function bindPortAsWritable(
  port: MessagePort,
  input?: { write(bytes: Uint8Array, done: (error?: Error | null) => void): void; end(): void },
): Writable {
  let ended = false;
  function end() {
    if (ended) return;
    ended = true;
    if (input) input.end();
    else {
      port.postMessage({ kind: 'stdin:eof' });
      port.close();
    }
  }
  const options: WritableOptions = {
    write(chunk, _encoding, cb) {
      try {
        if (input) {
          input.write(
            typeof chunk === 'string' ? new TextEncoder().encode(chunk) : (chunk as Uint8Array),
            cb,
          );
          return;
        }
        if (chunk instanceof Uint8Array) {
          // Its own bytes: cloning a view sends its whole ArrayBuffer (a pooled Buffer: the slab).
          port.postMessage(new Uint8Array(chunk));
        } else if (typeof chunk === 'string') {
          port.postMessage(new TextEncoder().encode(chunk));
        } else {
          // Object-mode payloads pass through verbatim.
          port.postMessage(chunk);
        }
        cb();
      } catch (err) {
        cb(err instanceof Error ? err : new Error(String(err)));
      }
    },
    // Node's `shutdown` is a later turn's of the loop: a process that blocks after `end()` holds the end.
    final(cb) {
      HOST_SET_TIMEOUT(() => {
        try {
          end();
          cb();
        } catch (err) {
          cb(err instanceof Error ? err : new Error(String(err)));
        }
      }, 0);
    },
  };
  const pipe = new Duplex({
    ...options,
    readable: false,
    allowHalfOpen: false,
    emitClose: false,
    destroy(error: Error | null, done: (error: Error | null) => void) {
      try {
        end();
      } finally {
        done(error);
        deferTask(() => pipe.emit('close'));
      }
    },
  } as ConstructorParameters<typeof Duplex>[0]);
  return pipe as unknown as Writable;
}
