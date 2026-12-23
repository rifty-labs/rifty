export interface BodyState {
  stream: ReadableStream<Uint8Array>;
  source: unknown;
  length: number | null;
}
export interface RequestState {
  body: BodyState | null;
  method: string;
  urlList: URL[];
  headersList: { entriesList: [string, string][] };
  redirect: RequestRedirect;
  cache: RequestCache;
  integrity: string;
  keepalive: boolean;
  referrer: URL | 'client' | 'no-referrer';
  referrerPolicy: ReferrerPolicy;
}
interface ResponseState {
  body: BodyState | null;
  type: ResponseType;
  status: number;
  statusText: string;
  urlList: URL[];
  headersList: unknown;
}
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
/** Undici's `lib/core/request.js`: one request, its headers validated, its handler driven. */
export interface DispatchRequest {
  readonly origin: string | URL;
  readonly path: string;
  readonly method: string;
  readonly host: string | null;
  /** `connection: close` asked for. */
  readonly reset: boolean | null;
  readonly contentLength: number | null;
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
export interface FetchClasses {
  Request: typeof Request;
  Response: typeof Response;
  Headers: typeof Headers;
  FormData: typeof FormData;
  fullyReadBody(
    body: BodyState,
    success: (bytes: Uint8Array<ArrayBuffer>) => void,
    failure: (error: unknown) => void,
  ): void;
  argumentLengthCheck(args: { length: number }, minimum: number, context: string): void;
  getRequestState(request: Request): RequestState;
  getRequestDispatcher(request: Request): unknown;
  getResponseState(response: Response): ResponseState;
  getHeadersList(headers: Headers): unknown;
  fromInnerResponse(state: ResponseState, guard: 'immutable'): Response;
  makeResponse(state: Partial<ResponseState>): ResponseState;
  HeadersList: new (entries?: Headers) => unknown;
  /** Undici's `fetch` from the point where the Request is made. */
  dispatchFetch(request: Request, dispatcher: Dispatcher): Promise<Response>;
  DispatchRequest: new (
    origin: string | URL,
    options: DispatchOptions,
    handler: DispatchHandler,
  ) => DispatchRequest;
  /** Undici 8's handler as the 7 `DispatchRequest` drives it; a 7 one as it is. */
  unwrapHandler(handler: DispatchHandler): DispatchHandler;
  errors: {
    RequestAbortedError: new () => Error;
    RequestContentLengthMismatchError: new () => Error;
    SocketError: new (message: string) => Error;
  };
}
declare function createFetchClasses(
  require: (specifier: string) => unknown,
  process: unknown,
  buffer: unknown,
  platform: {
    isProxy(value: unknown): boolean;
    toUSVString(value: string): string;
    isUSVString(value: string): boolean;
    emitWarning(message: string, options: { code: string }): void;
  },
): FetchClasses;
export default createFetchClasses;
