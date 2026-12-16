import { NotImplementedError, admitPool, rootStreamTick } from '@riftydev/io';
import { ref, unref } from '../internal/event-loop-keepalive.ts';
import { createNodeZlibBinding } from '../zlib-engine/index.ts';
import { queueIoCompletion, setImmediate } from './timers.ts';

// The queues hold the loop until dispatch. Node delivers the final callback
// on the stream's end/error tick, after the binding's completion returns.
const binding = createNodeZlibBinding(setImmediate, (complete) => {
  queueIoCompletion(() => {
    ref();
    try {
      admitPool(complete);
    } finally {
      rootStreamTick(unref);
    }
  });
});

export default function zlibModule(load: (binding: object) => Record<string, unknown>) {
  const zlib = load(binding);
  for (const name of [
    'Deflate',
    'Inflate',
    'DeflateRaw',
    'InflateRaw',
    'Gzip',
    'Gunzip',
    'Unzip',
  ]) {
    Object.defineProperty(zlib[name], 'name', { value: name });
  }

  // Keep the browser's named ceilings on each export, including the factories.
  for (const codec of ['brotli', 'zstd']) {
    for (const direction of ['Compress', 'Decompress']) {
      const method = codec + direction;
      const stream = method[0]!.toUpperCase() + method.slice(1);
      for (const name of [method, `${method}Sync`, stream, `create${stream}`]) {
        Object.defineProperty(zlib, name, {
          value: function unsupported() {
            throw new NotImplementedError(
              `zlib.${name}`,
              `${codec} not implemented yet; node:zlib has no working alternative`,
            );
          },
        });
      }
    }
  }

  return zlib;
}
