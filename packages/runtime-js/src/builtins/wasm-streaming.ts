/**
 * `WebAssembly.compileStreaming` and `instantiateStreaming` over Node's `Response`: the browser's take
 * only its own. The steps and errors are Node's `wasmStreamingCallback`; the module is compiled once the
 * body is whole.
 */
import { NotImplementedError } from '@riftydev/io';
import { ERR_INVALID_ARG_TYPE, nodeError } from '../internal/node-validators.ts';
import { runtimeProxy } from '../internal/proxy-identity.ts';
import { installWebAssemblyHold, isObject } from './host-async-hold.ts';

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
  if (isView(chunk))
    return new Uint8Array(chunk.buffer as ArrayBuffer, chunk.byteOffset, chunk.byteLength);
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  throw new InvalidChunk();
};

async function bytesOf(source: unknown, absent: Error): Promise<Uint8Array<ArrayBuffer>> {
  // `await`, not `Promise.resolve`/`then`: no replacement of the program's reaches it.
  const response = await source;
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
  if (response.body)
    for await (const chunk of response.body as unknown as AsyncIterable<unknown>) {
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
  const host = { compile: namespace.compile, instantiate: namespace.instantiate };
  installWebAssemblyHold({ WebAssembly: host });

  const compile = async (api: string, args: unknown[], options: unknown, absent: Error) => {
    const bytes = await bytesOf(args[0], absent);
    try {
      return await (host.compile as (...given: unknown[]) => Promise<WebAssembly.Module>)(
        bytes,
        options,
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
    compileStreaming: (args: unknown[], absent: Error) =>
      compile('compileStreaming', args, args[1], absent),
    instantiateStreaming: async (args: unknown[], absent: Error) => {
      const [, imports, options] = args;
      if (imports !== undefined && !isObject(imports))
        throw new TypeError('WebAssembly.instantiateStreaming(): Argument 1 must be an object');
      const module = await compile('instantiateStreaming', args, options, absent);
      return { module, instance: await host.instantiate(module, imports as WebAssembly.Imports) };
    },
  };
  for (const name of ['compileStreaming', 'instantiateStreaming'] as const) {
    const descriptor = findPropertyDescriptor(namespace, name);
    if (typeof descriptor?.value !== 'function') continue;
    Object.defineProperty(namespace, name, {
      ...descriptor,
      value: runtimeProxy(descriptor.value as object, {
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
