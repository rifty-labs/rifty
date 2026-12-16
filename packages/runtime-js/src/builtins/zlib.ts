import { NotImplementedError, admitPool, primordials } from '@riftydev/io';
import { ref, unref } from '../internal/event-loop-keepalive.ts';
import { type ScheduleWork, createNodeZlibBinding } from '../zlib-engine/index.ts';
import { inFlightIo } from './fs-io-submitted.ts';
import { clearImmediate, queueIoCompletion, setImmediate } from './timers.ts';

const enqueueMicrotask = queueMicrotask;
const { add, delete: remove } = Set.prototype;
const { apply } = Reflect;

// Exit joins the pool. Neither queued turn can run in the next SDK command.
function turn(queue: (run: () => void) => () => void): ScheduleWork {
  return (run) => {
    const pending = inFlightIo();
    const cancel = () => {
      apply(remove, pending, [cancel]);
      clear();
    };
    const clear = queue(() => {
      apply(remove, pending, [cancel]);
      run();
    });
    apply(add, pending, [cancel]);
  };
}

const work = turn((run) => {
  const id = setImmediate(run);
  return () => clearImmediate(id);
});
const completion = turn(queueIoCompletion);

// The queues hold the loop until dispatch. Node delivers the final callback
// on the stream's end/error tick, after the binding's completion returns.
const binding = createNodeZlibBinding(work, (complete) => {
  completion(() => {
    ref();
    try {
      admitPool(complete);
    } finally {
      enqueueMicrotask(unref);
    }
  });
});

function ceiling(name: string, codec: string) {
  // biome-ignore lint/complexity/useArrowFunction: constructed classes must throw the named gap too.
  return function () {
    throw new NotImplementedError(
      `zlib.${name}`,
      `${codec} not implemented yet; node:zlib has no working alternative`,
    );
  };
}

export default function zlibModule(
  load: (binding: object) => Record<string, unknown>,
  childTurn?: ScheduleWork,
) {
  // Child immediates already hold that process, dispatch errors there and cancel on exit.
  const zlib = load(childTurn ? createNodeZlibBinding(childTurn, childTurn) : binding);
  for (const name of [
    'Deflate',
    'Inflate',
    'DeflateRaw',
    'InflateRaw',
    'Gzip',
    'Gunzip',
    'Unzip',
  ]) {
    primordials.ObjectDefineProperty(zlib[name] as object, 'name', {
      __proto__: null,
      value: name,
    } as PropertyDescriptor);
  }

  // Keep the browser's named ceilings on each export, including the factories.
  for (const codec of ['brotli', 'zstd']) {
    for (const direction of ['Compress', 'Decompress']) {
      const method = codec + direction;
      const stream = method[0]!.toUpperCase() + method.slice(1);
      for (const name of [method, `${method}Sync`, stream, `create${stream}`]) {
        primordials.ObjectDefineProperty(zlib, name, {
          __proto__: null,
          value: ceiling(name, codec),
        } as PropertyDescriptor);
      }
    }
  }

  return zlib;
}
