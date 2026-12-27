import type { Readable, Writable } from '@riftydev/io';
import { WorkerReference } from './worker-reference.ts';

/** Read handles retain the loop; an idle write-only pipe has no active I/O. */
export function referenceChildPipe(stream: Readable | Writable, input: boolean): WorkerReference {
  const reference = new WorkerReference('PipeWrap');
  if (!input) reference.ref();
  Object.assign(stream, {
    ref() {
      if (!input) reference.ref();
      return stream;
    },
    unref() {
      // A pending write request retains independently of the pipe's ref flag.
      if (!input) reference.unref();
      return stream;
    },
  });
  if (input) {
    const writable = stream as Writable;
    const { _write: write, _final: final } = writable;
    writable._write = function (chunk, encoding, callback): void {
      retained((done) => write.call(this, chunk, encoding, done), callback);
    };
    if (final) {
      writable._final = function (callback): void {
        retained((done) => final.call(this, done), callback);
      };
    }
  }
  const dispose = () => WorkerReference.dispose(reference);
  stream.once('close', dispose);
  stream.once(input ? 'finish' : 'end', dispose);
  return reference;
}

/** Only a dispatched transport request, a write or the end, retains; corked buffers are idle. */
function retained(
  start: (done: (error?: Error | null) => void) => void,
  callback: (error?: Error | null) => void,
): void {
  const request = new WorkerReference('PipeWrap');
  request.ref();
  try {
    start((error) => {
      try {
        callback(error ?? null);
      } finally {
        WorkerReference.dispose(request);
      }
    });
  } catch (error) {
    WorkerReference.dispose(request);
    throw error;
  }
}
