import type { UndiciBindings } from './classes.js';

/** Undici's dispatcher contract, as its fetch uses it. */
export interface DispatchOptions {
  readonly origin: string | URL;
}
export interface DispatchHandler {
  onError(error: unknown): void;
}
export interface Dispatcher {
  dispatch(options: DispatchOptions, handler: DispatchHandler): boolean;
}
/** Undici's `lib/dispatcher/dispatcher-base.js`: refuses once closed or destroyed. */
export interface DispatcherBase extends Dispatcher {
  close(callback?: unknown): Promise<void> | undefined;
  destroy(error?: unknown, callback?: unknown): Promise<void> | undefined;
}
/** Undici's `lib/core/request.js`: one request, its headers validated, its handler driven. */
export interface DispatchRequest {
  readonly origin: string | URL;
  readonly path: string;
  readonly method: string;
  readonly host: string | null;
  /** `connection: close` asked for. */
  readonly reset: boolean | null;
  readonly contentLength: number | null;
  readonly headersTimeout?: number | null;
  readonly bodyTimeout?: number | null;
  /** Name, value, … */
  readonly headers: readonly (string | string[])[];
  readonly upgrade: string | null;
  readonly body: AsyncIterable<Uint8Array | string> | Uint8Array | object | null;
  readonly aborted: boolean;
  readonly completed: boolean;
  onConnect(abort: (error?: unknown) => void): void;
  onResponseStarted(): void;
  onHeaders(
    status: number,
    headers: readonly Uint8Array[],
    resume: () => void,
    statusText: string,
  ): boolean | undefined;
  onData(chunk: Uint8Array): boolean | undefined;
  onComplete(trailers: readonly Uint8Array[]): void;
  onError(error: unknown): void;
}
/** `require` also answers `undici/<path>`: a module of the class graph (`FetchClasses.shared`). */
export interface FetchAlgorithm {
  /** Undici's `fetch` from the point where the Request is made. */
  dispatchFetch(request: Request, dispatcher: Dispatcher): Promise<Response>;
  DispatchRequest: new (
    origin: string | URL,
    options: DispatchOptions,
    handler: DispatchHandler,
  ) => DispatchRequest;
  /** Hands `kDispatch` undici 8's handler as the 7 `DispatchRequest` drives it; a 7 one as it is. */
  DispatcherBase: new () => DispatcherBase;
  symbols: { readonly kClose: symbol; readonly kDestroy: symbol; readonly kDispatch: symbol };
  errors: {
    BodyTimeoutError: new () => Error;
    HeadersTimeoutError: new () => Error;
    RequestAbortedError: new () => Error;
    RequestContentLengthMismatchError: new () => Error;
    SocketError: new (message: string) => Error;
  };
}
declare function createFetchAlgorithm(...bindings: UndiciBindings): FetchAlgorithm;
export default createFetchAlgorithm;
