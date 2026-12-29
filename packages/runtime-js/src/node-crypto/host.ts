/**
 * The JS half of `tools/publishing/node-crypto/node-host.h`: Node's own `src/crypto/*.cc`, compiled
 * to wasm, reads and builds JS values through the handle table here. Part of the on-demand asset
 * (`asset.ts`), never of a base bundle.
 */
import type { NodeCryptoDeps } from './load.ts';

type Fn = (this: unknown, ...args: unknown[]) => unknown;
interface Exports {
  readonly memory: WebAssembly.Memory;
  readonly _initialize: () => void;
  readonly initialize: (target: number) => void;
  readonly initialize_tls: (tlsWrap: number, jsStream: number) => void;
  readonly run_immediate: (run: number) => void;
  readonly invoke: (callback: number, args: number, length: number, construct: boolean) => number;
  readonly run_work: (work: number) => void;
  readonly release: (native: number) => void;
}

/** node.h `enum encoding`, in order. */
const ENCODINGS = ['ascii', 'utf8', 'base64', 'utf16le', 'latin1', 'hex', 'buffer', 'base64url'];
const BUFFER = 6;
const NOTHING = new Uint8Array(0);
const PERSISTENT = 0x80000000;
const WASI_EBADF = 8;

/** What the bindings here share with the library over them. */
export interface HostDeps extends NodeCryptoDeps {
  /** `internalBinding('symbols')`, those C++ names. */
  readonly symbols: Record<string, symbol>;
  /** `internalBinding('stream_wrap').streamBaseState` */
  readonly streamBaseState: Int32Array;
}

/** `internalBinding`'s `crypto`, `tls_wrap` and `js_stream` over one instance of the module. */
export function createCryptoBinding(
  module: WebAssembly.Module,
  deps: HostDeps,
): { readonly crypto: object; readonly tls_wrap: object; readonly js_stream: object } {
  const { Buffer, types } = deps;
  // node-host.h's first handles, same order; a call from JS truncates back to what it found.
  const table: unknown[] = [undefined, undefined, null, true, false, Object.prototype];
  const persistent: unknown[] = [];
  /** Freed places of `persistent`. */
  const vacant: number[] = [];
  /** Internal fields: values, and pointers into the module. */
  const fields = new WeakMap<object, unknown[]>();
  const natives = new WeakMap<object, number>();
  const wrappers = new Map<number, WeakRef<object>>();
  let thrown: { readonly error: unknown } | undefined;
  /** A trap or a failed CHECK: Node's process would be gone, so no later call reaches the module. */
  let dead: { readonly error: unknown } | undefined;
  let decoded: Uint8Array = NOTHING;
  /** `this` of the innermost bound function: what a job scheduled by it keeps alive. */
  let self: unknown;
  /** That function: an error's stack starts at its caller, as one Node's C++ makes. */
  let current: Fn | undefined;
  let scheduled = 0;
  /** While a scheduled job ends: its `oncomplete`, called with no wasm frame below it. */
  let completes: (() => unknown)[] | undefined;

  let bytes = new Uint8Array(0);
  let view = new DataView(bytes.buffer);
  const memory = (): Uint8Array => {
    if (bytes.buffer !== wasm.memory.buffer) {
      bytes = new Uint8Array(wasm.memory.buffer);
      view = new DataView(wasm.memory.buffer);
    }
    return bytes;
  };
  const at = (handle: number): unknown => {
    const h = handle >>> 0;
    return h >= PERSISTENT ? persistent[h - PERSISTENT] : table[h];
  };
  const fixed = (value: unknown): number =>
    value === undefined || value === null || typeof value === 'boolean'
      ? table.indexOf(value, 1)
      : 0;
  const push = (value: unknown): number => fixed(value) || table.push(value) - 1;
  const list = (pointer: number, length: number): unknown[] => {
    memory();
    const values: unknown[] = [];
    for (let i = 0; i < length; i++) values.push(at(view.getUint32(pointer + i * 4, true)));
    return values;
  };
  const text = (pointer: number): string => {
    const start = pointer >>> 0;
    return Buffer.from(memory().slice(start, memory().indexOf(0, start))).toString('latin1');
  };
  const viewed = (value: unknown): Uint8Array => deps.viewBytes(value as ArrayBuffer);
  /** JS called from the module: a throw waits for the outermost bound function to return. */
  const guarded = (run: () => unknown): number => {
    try {
      return push(run());
    } catch (error) {
      thrown ??= { error };
      return 0;
    }
  };
  const rethrow = (): void => {
    if (thrown === undefined) return;
    const { error } = thrown;
    thrown = undefined;
    throw error;
  };
  const enter = <T>(run: () => T): T => {
    if (dead !== undefined) throw dead.error;
    try {
      return run();
    } catch (error) {
      dead = { error };
      throw error;
    }
  };

  const bound = (
    fn: Fn,
    callback: number,
    target: unknown,
    args: unknown[],
    construct: boolean,
  ) => {
    const mark = table.length;
    const outer = self;
    const caller = current;
    self = target;
    current = fn;
    table.push(target, ...args);
    let result: unknown;
    try {
      result = at(enter(() => wasm.invoke(callback, mark + 1, args.length, construct)));
    } finally {
      self = outer;
      current = caller;
      table.length = mark;
    }
    rethrow();
    return result;
  };
  const method = (callback: number): Fn => {
    const fn: Fn = function (...args) {
      return bound(fn, callback, this, args, false);
    };
    return fn;
  };
  /** A job runs once; a synchronous one is over then, and frees its half without waiting for a GC. */
  const jobRun = (callback: number): Fn => {
    const fn: Fn = function () {
      const waiting = scheduled;
      const result = bound(fn, callback, this, [], false);
      if (scheduled === waiting) enter(() => wasm.release(natives.get(this as object) as number));
      return result;
    };
    return fn;
  };
  const registry = new FinalizationRegistry<number>((native) => {
    if (dead === undefined) enter(() => wasm.release(native));
  });

  // A throw out of an import ends the module (`enter`). So none reads what a program can replace: the
  // clock, random numbers and bytes come from `deps`, captured before it, and what does run its code
  // is `guarded`.
  const node = {
    argument: (handle: number) => fixed(table[handle]) || handle,
    kind(handle: number): number {
      const value = at(handle);
      if (typeof value === 'string') return 1;
      if (typeof value === 'number') {
        const int32 = (value | 0) === value && !Object.is(value, -0);
        const uint32 = value >>> 0 === value && !Object.is(value, -0);
        return 2 | (int32 ? 4 : 0) | (uint32 ? 8 : 0);
      }
      if (typeof value === 'boolean') return 1024;
      if (typeof value === 'bigint') return 2048;
      if (typeof value === 'function') return 16 | 32;
      if (typeof value !== 'object' || value === null) return 0;
      if (Array.isArray(value)) return 16 | 64;
      if (ArrayBuffer.isView(value)) return 16 | 512;
      if (types.isArrayBuffer(value)) return 16 | 128;
      if (types.isSharedArrayBuffer(value)) return 16 | 256;
      return 16;
    },
    // `Uint32Value()` of what a program gave: its `valueOf` runs, and may throw.
    number(handle: number): number {
      let value = Number.NaN;
      guarded(() => {
        value = +(at(handle) as number);
      });
      return value;
    },
    from_number: (value: number) => table.push(value) - 1,
    from_bigint: (value: number) => push(BigInt(value)),
    from_utf8: (pointer: number, length: number) => node.encode(pointer, length, 1),
    encode(pointer: number, length: number, encoding: number): number {
      const start = pointer >>> 0;
      // A string longer than the engine's limit throws.
      return guarded(() => {
        const copy = Buffer.from(memory().slice(start, start + length).buffer);
        return encoding === BUFFER ? copy : copy.toString(ENCODINGS[encoding]);
      });
    },
    decode(handle: number, encoding: number): number {
      const value = at(handle);
      // StringBytes::Write: `buffer` is utf8.
      const from = encoding === BUFFER ? 'utf8' : ENCODINGS[encoding];
      decoded = typeof value === 'string' ? Buffer.from(value, from) : viewed(value);
      return decoded.length;
    },
    take(pointer: number): void {
      memory().set(decoded, pointer >>> 0);
      decoded = NOTHING;
    },
    byte_length: (handle: number) => viewed(at(handle)).length,
    read_bytes(handle: number, pointer: number): void {
      memory().set(viewed(at(handle)), pointer >>> 0);
    },
    write_bytes(handle: number, pointer: number): void {
      const to = viewed(at(handle));
      const start = pointer >>> 0;
      to.set(memory().subarray(start, start + to.length));
    },
    new_array_buffer(pointer: number, length: number): number {
      const start = pointer >>> 0;
      return push(
        start === 0 ? new ArrayBuffer(length) : memory().slice(start, start + length).buffer,
      );
    },
    new_buffer: (buffer: number, offset: number, length: number) =>
      push(Buffer.from(at(buffer) as ArrayBuffer, offset, length)),
    new_array: (pointer: number, length: number) => push(list(pointer, length)),
    new_object(proto: number, names: number, values: number, length: number): number {
      const object = Object.create(at(proto) as object | null) as Record<string, unknown>;
      const keys = list(names, length) as string[];
      const items = list(values, length);
      for (let i = 0; i < length; i++) object[keys[i] as string] = items[i];
      return push(object);
    },
    get: (object: number, key: number) =>
      guarded(() => (at(object) as Record<string, unknown>)[at(key) as string]),
    set(object: number, key: number, value: number): void {
      guarded(() => {
        (at(object) as Record<string, unknown>)[at(key) as string] = at(value);
      });
    },
    to_string: (handle: number) => guarded(() => String(at(handle))),
    new_error(type: number, message: number): number {
      const constructors = [Error, TypeError, RangeError, SyntaxError];
      const error = new (constructors[type] as ErrorConstructor)(at(message) as string);
      try {
        if (current !== undefined) Error.captureStackTrace?.(error, current);
        const { stack } = error;
        // V8 keeps the wasm frames above `current`.
        if (typeof stack === 'string') error.stack = stack.replace(/\n.*wasm:\/\/.*/g, '');
      } catch {
        // The read ran the program's `Error.prepareStackTrace`, and it threw: Node runs none here.
      }
      return push(error);
    },
    throw_error(handle: number): void {
      thrown ??= { error: at(handle) };
    },
    has_caught: () => (thrown === undefined ? 0 : 1),
    caught(): number {
      const error = thrown?.error;
      thrown = undefined;
      return push(error);
    },
    new_class(callback: number): number {
      // One that only C++ makes instances of.
      if (callback === 0) return push(class {});
      const cls: Fn = function (...args) {
        bound(cls, callback, this, args, true);
      };
      return push(cls);
    },
    class_name(cls: number, name: number): void {
      Object.defineProperty(at(cls), 'name', { value: at(name), configurable: true });
    },
    new_method: (callback: number) => push(method(callback)),
    set_method(target: number, name: number, callback: number): void {
      (at(target) as Record<string, unknown>)[text(name)] = method(callback);
    },
    set_proto_method(cls: number, name: number, callback: number): void {
      const key = text(name);
      (at(cls) as { prototype: Record<string, unknown> }).prototype[key] =
        key === 'run' ? jobRun(callback) : method(callback);
    },
    set_proto_getter(cls: number, name: number, getter: number): void {
      const read = at(getter) as Fn;
      Object.defineProperty((at(cls) as { prototype: object }).prototype, at(name) as string, {
        get() {
          // V8 checks the signature.
          if (!natives.has(this)) throw new TypeError('Illegal invocation');
          return Reflect.apply(read, this, []);
        },
      });
    },
    // A proxy's `getPrototypeOf` may throw.
    instance_of: (value: number, cls: number) =>
      at(guarded(() => at(value) instanceof (at(cls) as Fn))) === true ? 1 : 0,
    call(callee: number, target: number, pointer: number, length: number): number {
      const args = list(pointer, length);
      const [fn, receiver] = [at(callee) as Fn, at(target)];
      if (completes !== undefined) {
        completes.push(() => Reflect.apply(fn, receiver, args));
        return 0;
      }
      return guarded(() => Reflect.apply(fn, receiver, args));
    },
    construct(callee: number, pointer: number, length: number): number {
      const args = list(pointer, length);
      return guarded(() => Reflect.construct(at(callee) as Fn, args));
    },
    set_proto_accessor(cls: number, name: number, getter: number, setter: number): void {
      Object.defineProperty((at(cls) as { prototype: object }).prototype, at(name) as string, {
        get: at(getter) as () => unknown,
        set: at(setter) as (value: unknown) => void,
      });
    },
    set_proto_value(cls: number, name: number, value: number): void {
      (at(cls) as { prototype: Record<string, unknown> }).prototype[at(name) as string] = at(value);
    },
    inherit(cls: number, parent: number): void {
      const prototypes = [cls, parent].map((c) => (at(c) as { prototype: object }).prototype);
      Object.setPrototypeOf(prototypes[0] as object, prototypes[1] as object);
    },
    new_with: (cls: number) => push(Object.create((at(cls) as { prototype: object }).prototype)),
    persist(handle: number): number {
      const value = at(handle);
      const place = vacant.pop() ?? persistent.length;
      persistent[place] = value;
      return PERSISTENT + place;
    },
    unpersist(handle: number): void {
      const place = (handle >>> 0) - PERSISTENT;
      persistent[place] = undefined;
      vacant.push(place);
    },
    symbol(name: number): number {
      const found = deps.symbols[text(name)];
      return found ? push(found) : node.fail(name, 0, 0);
    },
    new_date: (ms: number) => push(new Date(ms)),
    has: (object: number, key: number) =>
      at(guarded(() => (at(key) as string) in (at(object) as object))) === true ? 1 : 0,
    string_length: (handle: number) => (at(handle) as string).length,
    field: (object: number, index: number) => push(fields.get(at(object) as object)?.[index]),
    set_field(object: number, index: number, value: number): void {
      node.set_pointer(object, index, at(value));
    },
    pointer: (object: number, index: number) =>
      (fields.get(at(object) as object)?.[index] as number | undefined) ?? 0,
    set_pointer(object: number, index: number, value: unknown): void {
      const owner = at(object) as object;
      const list = fields.get(owner) ?? [];
      list[index] = value;
      fields.set(owner, list);
    },
    stream_state(index: number, value: number): void {
      deps.streamBaseState[index] = value;
    },
    uncaught(handle: number): void {
      const error = at(handle);
      deps.schedule(() => {
        throw error;
      });
    },
    now: () => deps.now(),
    immediate(run: number): void {
      deps.schedule(() => {
        const mark = table.length;
        try {
          enter(() => wasm.run_immediate(run));
        } finally {
          table.length = mark;
        }
        rethrow();
      });
    },
    wrap(object: number, native: number): void {
      const wrapper = at(object) as object;
      natives.set(wrapper, native);
      wrappers.set(native, new WeakRef(wrapper));
      registry.register(wrapper, native, wrapper);
    },
    unwrap(native: number): void {
      const wrapper = wrappers.get(native)?.deref();
      wrappers.delete(native);
      if (wrapper === undefined) return;
      natives.delete(wrapper);
      registry.unregister(wrapper);
    },
    native: (object: number) => natives.get(at(object) as object) ?? 0,
    wrapper: (native: number) => push(wrappers.get(native)?.deref()),
    schedule(work: number): void {
      const job = self;
      scheduled++;
      deps.schedule(() => {
        const mark = table.length;
        self = job;
        const calls: (() => unknown)[] = [];
        completes = calls;
        try {
          enter(() => wasm.run_work(work));
        } finally {
          completes = undefined;
          self = undefined;
          table.length = mark;
        }
        rethrow();
        for (const call of calls) call();
      });
    },
    // A program's own `process.emitWarning` may throw.
    deprecate(message: number, code: number): void {
      guarded(() => deps.emitWarning(text(message), 'DeprecationWarning', text(code)));
    },
    fail(what: number, file: number, line: number): never {
      throw new Error(`rifty: node:crypto assertion failed: ${text(what)} (${text(file)}:${line})`);
    },
  };

  // OpenSSL asks a system for entropy, the time and, never successfully, its configuration files.
  const wasi: Record<string, (...args: number[]) => number> = {
    random_get(pointer = 0, length = 0) {
      deps.randomFill(memory().subarray(pointer >>> 0, (pointer >>> 0) + length));
      return 0;
    },
    clock_time_get(_id, _precision, pointer = 0) {
      memory();
      view.setBigUint64(pointer, BigInt(deps.now()) * 1000000n, true);
      return 0;
    },
    environ_sizes_get(count = 0, size = 0) {
      memory();
      view.setUint32(count, 0, true);
      view.setUint32(size, 0, true);
      return 0;
    },
    environ_get: () => 0,
  };
  const imports: Record<string, Record<string, WebAssembly.ImportValue>> = {
    node,
    wasi_snapshot_preview1: {},
  };
  for (const { module: from, name } of WebAssembly.Module.imports(module))
    if (from !== 'node')
      (imports[from] as Record<string, unknown>)[name] = wasi[name] ?? (() => WASI_EBADF);

  const wasm = new WebAssembly.Instance(module, imports).exports as unknown as Exports;
  wasm._initialize();
  const bindings = { crypto: {}, tls_wrap: {}, js_stream: {} };
  table.push(bindings.crypto, bindings.tls_wrap, bindings.js_stream);
  wasm.initialize(6);
  wasm.initialize_tls(7, 8);
  table.length = 6;
  rethrow();
  return bindings;
}
