import { NotImplementedError, admitPool, primordials } from '@riftydev/io';
import { enqueueMicrotask } from '@riftydev/io/internal';
import { type NodeZlibCore, createNodeZlib } from '@riftydev/io/internal/zlib';
import { ref, unref } from '../internal/event-loop-keepalive.ts';
import { type ScheduleWork, createNodeZlibBinding } from '../zlib-engine/from-file.ts';
import { inFlightIo, submitIo } from './fs-io-submitted.ts';
import type { SameRealmCallbacks } from './process-bootstrap-identity.ts';
import { clearImmediate, queueIoCompletion, queueRequestTurn } from './timers.ts';

const { delete: remove } = Set.prototype;
const { apply } = Reflect;

const classes = [
  'Deflate',
  'Inflate',
  'DeflateRaw',
  'InflateRaw',
  'Gzip',
  'Gunzip',
  'Unzip',
  'BrotliCompress',
  'BrotliDecompress',
];
const gaps: string[] = [];
for (const direction of ['Compress', 'Decompress'])
  gaps.push(
    `zstd${direction}`,
    `zstd${direction}Sync`,
    `Zstd${direction}`,
    `createZstd${direction}`,
  );

function work(run: () => void) {
  const id = queueRequestTurn(run);
  return () => clearImmediate(id);
}

// Both turns belong to this process's pool, including when scheduled from a promise.
function turn(
  owner: SameRealmCallbacks | undefined,
  queue: typeof queueIoCompletion,
): ScheduleWork {
  return (run) => {
    if (owner?.retired()) return;
    const pending = inFlightIo(owner);
    const cancel = () => {
      apply(remove, pending, [cancel]);
      clear();
    };
    const clear = queue(() => {
      apply(remove, pending, [cancel]);
      if (owner) owner.invoke(run);
      else run();
    });
    submitIo(pending, cancel);
  };
}

function deliver(complete: () => void) {
  ref();
  try {
    admitPool(complete);
  } finally {
    // Hold through end/error ticks even if guest nextTick is intercepted.
    enqueueMicrotask(unref);
  }
}

function ceiling(name: string) {
  // biome-ignore lint/complexity/useArrowFunction: constructed classes must throw the named gap too.
  return function () {
    throw new NotImplementedError(
      `zlib.${name}`,
      'zstd not implemented yet; node:zlib has no working alternative',
    );
  };
}

/** `node:zlib` of a process: Node's lib/zlib.js on its stream core (`core`) and the wasm engines. */
export default function zlibModule(core: NodeZlibCore, owner?: SameRealmCallbacks) {
  const completion = turn(owner, queueIoCompletion);
  const { symbols } = core.load('internal/async_hooks') as { symbols: { owner_symbol: symbol } };
  const zlib = createNodeZlib(
    core,
    createNodeZlibBinding(
      turn(owner, work),
      (cb) => completion(() => deliver(cb)),
      symbols.owner_symbol,
    ),
    primordials,
  );
  for (let i = 0; i < classes.length; i++) {
    const name = classes[i]!;
    primordials.ObjectDefineProperty(zlib[name] as object, 'name', {
      __proto__: null,
      value: name,
    } as PropertyDescriptor);
  }
  for (let i = 0; i < gaps.length; i++) {
    const gap = gaps[i]!;
    primordials.ObjectDefineProperty(zlib, gap, {
      __proto__: null,
      value: ceiling(gap),
    } as PropertyDescriptor);
  }
  return zlib;
}
