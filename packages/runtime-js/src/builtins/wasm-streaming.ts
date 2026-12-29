/**
 * `WebAssembly.compileStreaming` and `instantiateStreaming` over Node's `Response`: the browser's take
 * only its own. The steps and errors are Node's `wasmStreamingCallback`; the module is compiled once the
 * body is whole.
 */
import { NotImplementedError } from '@riftydev/io';
import { ERR_INVALID_ARG_TYPE, nodeError } from '../internal/node-validators.ts';
import { hold, isObject, wrapFunction } from './host-async-hold.ts';
import { readActiveNodeProcess, sameRealmCallbacks } from './process-bootstrap-identity.ts';
import { isNodeProcessExiting } from './process-lifecycle-events.ts';
import { currentTimerBoundary } from './timers.ts';

const ERR_WEBASSEMBLY_RESPONSE = nodeError(
  TypeError,
  'ERR_WEBASSEMBLY_RESPONSE',
  (_, reason: string) => `WebAssembly response ${reason}`,
);
const InvalidChunk = nodeError(
  TypeError,
  'ERR_INVALID_ARG_TYPE',
  () => 'chunk must be an ArrayBufferView or an ArrayBuffer',
);
const { isView } = ArrayBuffer;

export type StreamingNamespace = Pick<
  typeof WebAssembly,
  'compile' | 'instantiate' | 'compileStreaming' | 'instantiateStreaming'
>;

let NodeResponse: typeof Response | undefined;
/** Of the realm's fetch; a composition without one has no body to read. */
export function setStreamingResponse(response: typeof Response): void {
  NodeResponse = response;
}

const viewOf = (chunk: unknown): Uint8Array<ArrayBuffer> => {
  if (!isView(chunk) && !(chunk instanceof ArrayBuffer)) throw new InvalidChunk();
  // A detached one is empty too, and no view can be made of it.
  if (chunk.byteLength === 0) return new Uint8Array();
  return isView(chunk)
    ? new Uint8Array(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength)
    : new Uint8Array(chunk);
};

/** What V8 takes of the compile options, in its order: read inside the call. */
function readOptions(given: unknown): object | undefined {
  if (!isObject(given)) return undefined;
  const { builtins } = given as { builtins?: ArrayLike<unknown> };
  const names: unknown[] = [];
  if (isObject(builtins))
    for (let i = 0, { length } = builtins; i < length; i++)
      if (i in builtins) names.push(builtins[i]);
  const { importedStringConstants } = given as { importedStringConstants?: unknown };
  return { builtins: names, importedStringConstants };
}

/** The program that calls: whether it has ended, for good. */
function ended(): () => boolean {
  const owner = sameRealmCallbacks();
  const process = readActiveNodeProcess();
  const command = currentTimerBoundary();
  return () =>
    owner ? owner.retired() : command?.retired === true || isNodeProcessExiting(process);
}
const { Promise: HostPromise } = globalThis;
/** One a call: a shared one would keep every call that waits on it. */
const never = () => new HostPromise<never>(() => {});

async function bytesOf(
  source: unknown,
  absent: Error,
  gone: () => boolean,
): Promise<Uint8Array<ArrayBuffer>> {
  // `await`, not `Promise.resolve`/`then`: no replacement of the program's reaches it.
  const response = await source;
  if (gone()) return await never();
  if (!NodeResponse) throw absent;
  if (!(response instanceof NodeResponse))
    throw new ERR_INVALID_ARG_TYPE(
      'source',
      ['Response', 'Promise resolving to Response'],
      response,
    );
  const contentType = response.headers.get('Content-Type');
  if (contentType !== 'application/wasm')
    throw new ERR_WEBASSEMBLY_RESPONSE(`has unsupported MIME type '${contentType}'`);
  if (!response.ok) throw new ERR_WEBASSEMBLY_RESPONSE(`has status code ${response.status}`);
  if (response.bodyUsed) throw new ERR_WEBASSEMBLY_RESPONSE('body has already been used');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const { body } = response;
  if (body)
    for await (const chunk of body as unknown as AsyncIterable<unknown>) {
      // Not left: that would call the program's `cancel()`.
      if (gone()) await never();
      // V8 has its own copy: the program may reuse the chunk.
      const copy = viewOf(chunk).slice();
      size += chunks[chunks.push(copy) - 1]?.byteLength ?? 0;
    }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** Name, length and descriptors stay the browser's. */
export function installWebAssemblyStreaming(namespace: StreamingNamespace | undefined): void {
  if (namespace === undefined) return;
  // The program's own `WebAssembly.compile` is not called (pdf.js watches it).
  const { compile: hostCompile, instantiate: hostInstantiate } = namespace;

  /** A call of its own to the program: held for it, and never told to one that has ended, as by Node's loop. */
  const calling = () => {
    const owner = sameRealmCallbacks();
    const gone = ended();
    const call = async <T>(run: () => Promise<T>): Promise<T> => {
      if (gone()) return await never();
      let told: () => T;
      try {
        const value = await hold(run(), true, owner);
        told = () => value;
      } catch (error) {
        told = () => {
          throw error;
        };
      }
      return gone() ? await never() : told();
    };
    return { call, gone };
  };
  const compile = async (
    api: string,
    source: unknown,
    options: object | undefined,
    absent: Error,
    { call, gone }: ReturnType<typeof calling>,
  ) => {
    const bytes = await bytesOf(source, absent, gone);
    try {
      return await call(() =>
        (hostCompile as (...given: unknown[]) => Promise<WebAssembly.Module>)(bytes, options),
      );
    } catch (error) {
      if (error instanceof WebAssembly.CompileError)
        error.message = error.message
          .replace('WebAssembly.compile()', `WebAssembly.${api}()`)
          .replace('BufferSource argument is empty', 'expected 4 bytes, fell off end @+0');
      throw error;
    }
  };
  const calls = {
    // `await` at each return of a promise: `return` alone would ask it for the program's `then`.
    compileStreaming: async ([source, options]: unknown[], absent: Error) =>
      await compile('compileStreaming', source, readOptions(options), absent, calling()),
    instantiateStreaming: async ([source, imports, options]: unknown[], absent: Error) => {
      if (imports !== undefined && !isObject(imports))
        throw new TypeError('WebAssembly.instantiateStreaming(): Argument 1 must be an object');
      const caller = calling();
      const read = readOptions(options);
      const module = await compile('instantiateStreaming', source, read, absent, caller);
      const instance = await caller.call(() =>
        hostInstantiate(module, imports as WebAssembly.Imports),
      );
      return { module, instance };
    },
  };
  for (const name of ['compileStreaming', 'instantiateStreaming'] as const) {
    const descriptor = findPropertyDescriptor(namespace, name);
    if (typeof descriptor?.value !== 'function') continue;
    Object.defineProperty(namespace, name, {
      ...descriptor,
      value: wrapFunction(descriptor.value as object, {
        // Made at the call, for the program's frames.
        apply: (_target, _this, args: unknown[]) =>
          calls[name](args, new NotImplementedError(`WebAssembly.${name}`)),
      }),
    });
  }
}

function findPropertyDescriptor(target: object, key: PropertyKey): PropertyDescriptor | undefined {
  for (let owner: object | null = target; owner !== null; owner = Object.getPrototypeOf(owner)) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, key);
    if (descriptor !== undefined) return descriptor;
  }
  return undefined;
}
