// Preload of each probed worker (`probe.mjs` adds `--import` of this file to its argv). Product
// code untouched: `dist/child.js`'s `isolated-vm` resolves to `ivm-shim.mjs`; at levels `light` /
// `full` its read of `guest.js` returns the instrumented bundle (`instrument.mjs`). Request
// arrival on stdin and the frames written to fd 3 are seen beside the worker's own handlers.
// One JSON line per event in `<dir>/worker-<pid>.jsonl`; `t` = CLOCK_MONOTONIC ms.
import fs, { openSync, writeSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import net, { Socket } from 'node:net';
import { instrumentGuest } from './instrument.mjs';

const params = new URL(import.meta.url).searchParams;
const dir = params.get('dir');
const level = params.get('level');
globalThis.__probeLevel = level;
const out = openSync(`${dir}/worker-${process.pid}.jsonl`, 'a');
const now = () => Number(process.hrtime.bigint()) / 1e6;
const emit = (call, ev, extra) =>
  writeSync(out, `${JSON.stringify({ p: process.pid, call, ev, t: now(), ...extra })}\n`);
globalThis.__probeEmit = emit;
emit(undefined, 'start', { uptime: process.uptime() * 1000 });

const shim = new URL('./ivm-shim.mjs', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'isolated-vm' && context.parentURL?.endsWith('/dist/child.js'))
      return { url: shim, shortCircuit: true };
    return next(specifier, context);
  },
});

if (level === 'light' || level === 'full') {
  const read = fs.readFileSync;
  fs.readFileSync = function (file, ...rest) {
    const path = file instanceof URL ? file.pathname : String(file);
    if (!path.endsWith('/dist/guest.js')) return read.call(this, file, ...rest);
    const t0 = now();
    const text = instrumentGuest(read.call(this, file, 'utf8'));
    emit(undefined, 'instrumented', { t0, t1: now(), bytes: text.length });
    return text;
  };
}

// stdin: a sandbox run's request is a `bytes` line + its raw bytes (the state), then its own line.
let body = 0;
let head = '';
let first;
const onChunk = (chunk) => {
  const t = now();
  first ??= t;
  for (let from = 0; from < chunk.length; ) {
    if (body > 0) {
      const n = Math.min(body, chunk.length - from);
      body -= n;
      from += n;
      continue;
    }
    const nl = chunk.indexOf(10, from);
    const end = nl < 0 ? chunk.length : nl;
    head += chunk.subarray(from, Math.min(end, from + 256 - head.length)).toString('latin1');
    from = end + 1;
    if (nl < 0) break;
    const bytes = /^\{"type":"bytes","bytes":(\d+)/.exec(head);
    const run = /^\{"type":"run"[^}]*?"call":(\d+)/.exec(head);
    head = '';
    if (bytes) {
      body = Number(bytes[1]);
      continue;
    }
    if (run) emit(Number(run[1]), 'in', { t0: first, t1: t });
    first = undefined;
  }
};
const RealSocket = net.Socket;
net.Socket = class extends RealSocket {
  constructor(options) {
    if (options?.fd === 0 && options.onread !== undefined) {
      emit(undefined, 'ready');
      const { buffer, callback } = options.onread;
      super({
        ...options,
        onread: {
          buffer,
          callback: (n, buf) => {
            onChunk(Buffer.from(buf.buffer, buf.byteOffset, n));
            return callback(n, buf);
          },
        },
      });
    } else super(options);
  }
};
syncBuiltinESMExports();

const parse = JSON.parse;
JSON.parse = (text, reviver) => {
  const value = parse(text, reviver);
  // `run(request)` makes its isolate synchronously once the request is whole: the shim tags it.
  if (value?.type === 'run') globalThis.__probeCall = value.call;
  return value;
};

// Frames on fd 3: `[u32 length][u8 kind][u32 call]` heads each; a terminal + `gone` may share a write.
const KINDS = {
  1: 'output',
  2: 'exit',
  3: 'memory',
  4: 'error',
  5: 'retire',
  6: 'state',
  7: 'refused',
  8: 'gone',
};
const write = Socket.prototype.write;
Socket.prototype.write = function (data, encoding, cb) {
  if (
    this === process.stdout ||
    this === process.stderr ||
    !(data instanceof Uint8Array) ||
    data.byteLength < 9
  )
    return write.call(this, data, encoding, cb);
  const kind = KINDS[data[4]] ?? `k${data[4]}`;
  const call = new DataView(data.buffer, data.byteOffset).getUint32(5);
  const t0 = now();
  if (kind === 'exit') {
    // At dispatch, not in the write's callback: a retiring worker may exit before it runs (analysis reads t0).
    const queued = write.call(this, data, encoding, cb);
    emit(call, 'w:exit', { t0, t1: now(), bytes: data.byteLength });
    return queued;
  }
  const done = typeof encoding === 'function' ? encoding : cb;
  return write.call(this, data, (error) => {
    emit(call, `w:${kind}`, { t0, t1: now(), bytes: data.byteLength });
    done?.(error);
  });
};
