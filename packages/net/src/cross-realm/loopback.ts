/**
 * One HTTP exchange between two realms of a project (ADR-0180, ADR-0633): the request goes out on the
 * port's channel; the owner answers on the exchange's own channel, where every later frame goes.
 * Each side sends one body and receives one, so the body frames need no direction. A chunk goes
 * only on the reader's `pull`: the backpressure of both bodies.
 */
import { type HttpExchangeRequest, openHostBroadcastChannel } from '@riftydev/io';
import type { PortHandler } from '../port-registrations.ts';

type HeaderPairs = readonly (readonly [string, string])[];

interface OpenFrame {
  readonly requestId: string;
  readonly realm: string;
  readonly url: string;
  readonly method: string;
  readonly headers: HeaderPairs;
  /** The request has a body: it follows on the exchange's channel. */
  readonly body: boolean;
}

type ExchangeFrame =
  /** The port's owner took the request: tells a slow handler from a port nobody owns. */
  | { readonly type: 'accept'; readonly realm: string }
  | {
      readonly type: 'head';
      readonly status: number;
      readonly statusText: string;
      readonly headers: HeaderPairs;
      readonly body: boolean;
    }
  /** Room for one more chunk; the first needs none (`accept` and `head` say its reader is there). */
  | { readonly type: 'pull' }
  | { readonly type: 'chunk'; readonly data: Uint8Array }
  | { readonly type: 'end' }
  /** The reader wants no more of this body; the exchange goes on. */
  | { readonly type: 'stop' }
  /** The sender's connection is gone, with its error when it has one to tell. */
  | { readonly type: 'reset'; readonly error?: WireError };

interface WireError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
}

/** Bounds one structured clone, and what is in flight unread. */
const MAX_CHUNK_BYTES = 64 * 1024;
/** Frames a realm posted right before it died may still be on their way: another pipe than locks. */
const LAST_FRAMES_MS = 100;
/** Past any timer: only its hold on the event loop is used. */
const NEVER_MS = 2 ** 31 - 1;

/** The port's channel, and the lock its owner holds while it is bound. */
const portName = (port: number): string => `rifty:loopback-port:${port}`;

const randomId = (): string => Math.random().toString(36).slice(2);

// A killed realm says nothing, but its Web Locks go: each realm in an exchange holds its own for
// life, and the peer waits for it. Read now: a guest may replace `navigator`.
const { navigator } = globalThis;
const REALM = randomId();
const realmLock = (realm: string): string => `rifty:realm:${realm}`;
let held: Promise<void> | undefined;
function holdRealmLock(): Promise<void> {
  held ??= new Promise((resolve, reject) => {
    navigator.locks
      .request(realmLock(REALM), () => {
        resolve();
        return new Promise(() => {});
      })
      .catch(reject);
  });
  return held;
}

function hangUp(): Error {
  return Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
}

function wireError(err: unknown): WireError {
  const { name, message, code } = Object(err) as Partial<WireError>;
  return {
    name: String(name ?? 'Error'),
    message: String(message ?? err),
    ...(typeof code === 'string' ? { code } : {}),
  };
}

function fromWire({ name, message, code }: WireError): Error {
  const error = Object.assign(new Error(message), code === undefined ? {} : { code });
  if (name !== 'Error') error.name = name;
  return error;
}

interface SocketTimer {
  ref?(): void;
  unref?(): void;
}

class RealmExchange {
  readonly #channel: BroadcastChannel;
  readonly #lost: (err: Error) => void;
  readonly #over = new AbortController();
  /** A half not finished yet: this side's body, the peer's. */
  #sending: boolean;
  #receiving = true;
  #source: ReadableStreamDefaultReader<Uint8Array> | undefined;
  #sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** The reader waits for a chunk. */
  #arrived: (() => void) | undefined;
  /** The peer may send a chunk: its first always. */
  #granted = true;
  #credits = 0;
  #credited: (() => void) | undefined;
  onAccept: (() => void) | undefined;
  onHead: ((head: Extract<ExchangeFrame, { type: 'head' }>) => void) | undefined;

  /** The client's socket on its event loop: held while it sends or waits, not while its reader is behind. */
  readonly #socket: SocketTimer | undefined;
  #waiting = true;

  /** `lost`: the connection ended with this error before both halves did. */
  constructor(
    requestId: string,
    sending: boolean,
    lost: (err: Error) => void,
    socket?: SocketTimer,
  ) {
    this.#sending = sending;
    this.#lost = lost;
    this.#socket = socket;
    this.#channel = openHostBroadcastChannel(`rifty:loopback:${requestId}`);
    this.#channel.addEventListener('message', this.#onMessage);
  }

  /** Aborts when the connection is over, however it ended. */
  get over(): AbortSignal {
    return this.#over.signal;
  }

  post(frame: ExchangeFrame): void {
    if (!this.#over.signal.aborted) this.#channel.postMessage(frame);
  }

  /** The peer's reader is there. */
  opened(peerRealm?: string): void {
    this.#credits++;
    this.#credited?.();
    if (peerRealm === undefined) return;
    navigator.locks
      .request(realmLock(peerRealm), { signal: this.#over.signal }, () => {
        setTimeout(() => this.#end(hangUp()), LAST_FRAMES_MS);
      })
      .catch(() => {}); // Over first: the wait is aborted.
  }

  /** This side ends the connection. */
  reset(error?: unknown): void {
    this.post(error === undefined ? { type: 'reset' } : { type: 'reset', error: wireError(error) });
    this.#end(error instanceof Error ? error : hangUp());
  }

  /** The peer's body, pulled one chunk ahead of its reader. */
  receive(cancelled: () => void): ReadableStream<Uint8Array> {
    return new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          this.#sink = controller;
        },
        pull: () => {
          if (!this.#granted) this.post({ type: 'pull' });
          this.#granted = true;
          this.#hold(true);
          return new Promise<void>((resolve) => {
            this.#arrived = resolve;
          });
        },
        cancel: () => {
          this.#sink = undefined;
          this.#arrived?.();
          cancelled();
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: MAX_CHUNK_BYTES }),
    );
  }

  /** The peer has no more to say, or this side does not want it. */
  received(): void {
    this.#receiving = false;
    this.#finish();
  }

  async send(body: ReadableStream<Uint8Array> | null): Promise<void> {
    try {
      const reader = body?.getReader();
      this.#source = reader;
      while (reader) {
        await this.#credit();
        if (!this.#sending) {
          await reader.cancel();
          break;
        }
        const { done, value } = await reader.read();
        if (done) break;
        for (let offset = 0; offset < value.byteLength; offset += MAX_CHUNK_BYTES) {
          await this.#credit();
          this.#credits--;
          // Exact copy: cloning a view sends its whole ArrayBuffer (a pooled Buffer: the slab).
          const data = new Uint8Array(value.subarray(offset, offset + MAX_CHUNK_BYTES));
          this.post({ type: 'chunk', data });
        }
      }
    } catch (err) {
      this.reset(err);
      return;
    }
    if (body && this.#sending) this.post({ type: 'end' });
    this.#sending = false;
    this.#finish();
  }

  #hold(waiting: boolean): void {
    this.#waiting = waiting;
    if (waiting || this.#sending) this.#socket?.ref?.();
    else this.#socket?.unref?.();
  }

  async #credit(): Promise<void> {
    while (this.#credits <= 0 && this.#sending) {
      await new Promise<void>((resolve) => {
        this.#credited = resolve;
      });
    }
  }

  #stopSending(): void {
    this.#sending = false;
    this.#credited?.();
    this.#source?.cancel().catch(() => {});
  }

  #finish(): void {
    if (!this.#sending && !this.#receiving) this.#close();
    else this.#hold(this.#waiting);
  }

  #end(err: Error): void {
    if (this.#over.signal.aborted) return;
    this.#close();
    this.#sink?.error(err);
    this.#arrived?.();
    this.#lost(err);
    this.#stopSending();
  }

  #close(): void {
    if (this.#over.signal.aborted) return;
    this.#over.abort();
    this.#channel.removeEventListener('message', this.#onMessage);
    this.#channel.close();
  }

  #onMessage = (event: MessageEvent): void => {
    const frame = event.data as ExchangeFrame;
    switch (frame.type) {
      case 'accept':
        this.opened(frame.realm);
        this.onAccept?.();
        break;
      case 'head':
        this.onHead?.(frame);
        break;
      case 'pull':
        this.#credits++;
        this.#credited?.();
        break;
      case 'chunk':
        this.#granted = false;
        this.#hold(false);
        this.#sink?.enqueue(frame.data);
        this.#arrived?.();
        break;
      case 'end':
        this.#sink?.close();
        this.#sink = undefined;
        this.#arrived?.();
        this.received();
        break;
      case 'stop':
        this.#stopSending();
        this.#finish();
        break;
      case 'reset':
        this.#end(frame.error === undefined ? hangUp() : fromWire(frame.error));
    }
  };
}

/** A bound port answers the other realms until the returned teardown. */
export function serveSiblingRealms(port: number, handler: PortHandler): () => void {
  const channel = openHostBroadcastChannel(portName(port));
  channel.onmessage = ({ data }: MessageEvent<OpenFrame>) => void answer(data, handler);
  const bound = new AbortController();
  // Without Web Locks (the isolate, an insecure page) no realm asks for it.
  void holdPort(port, bound.signal).catch(() => {});
  return () => {
    channel.close();
    bound.abort();
  };
}

/** Says the port is bound when its realm cannot: a server busy in synchronous code. */
async function holdPort(port: number, signal: AbortSignal): Promise<void> {
  const unbound = new Promise<void>((resolve) => {
    signal.addEventListener('abort', () => resolve());
  });
  await navigator.locks.request(portName(port), { signal }, () => unbound);
}

async function answer(frame: OpenFrame, handler: PortHandler): Promise<void> {
  const connection = new AbortController();
  const exchange = new RealmExchange(frame.requestId, true, (err) => connection.abort(err));
  // A server may answer an upload it stopped reading.
  const body = frame.body
    ? exchange.receive(() => {
        exchange.post({ type: 'stop' });
        exchange.received();
      })
    : null;
  if (!frame.body) exchange.received();
  await holdRealmLock();
  exchange.post({ type: 'accept', realm: REALM });
  exchange.opened(frame.realm);
  const init: RequestInit & { duplex: 'half' } = {
    method: frame.method,
    headers: frame.headers as [string, string][],
    body,
    duplex: 'half',
    signal: connection.signal,
  };
  try {
    const response = await handler(new Request(frame.url, init));
    exchange.post({
      type: 'head',
      status: response.status,
      statusText: response.statusText,
      headers: [...response.headers],
      body: response.body !== null,
    });
    await exchange.send(response.body);
  } catch (err) {
    exchange.reset(err);
  }
}

/**
 * The client. No `accept` within `probeMs`, and the realm that held the port's lock at the request,
 * if any, let go of it: `refused`. A lost connection rejects, or errors the response's body.
 */
export async function requestSiblingRealm(
  port: number,
  { url, method, headers, body, signal }: HttpExchangeRequest,
  probeMs: number,
  refused: Error,
): Promise<Response> {
  await holdRealmLock();
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const requestId = randomId();
    const socket = setInterval(() => {}, NEVER_MS);
    const portChannel = openHostBroadcastChannel(portName(port));
    const accepted = new AbortController();
    const probed = (): void => {
      clearTimeout(probe);
      accepted.abort();
      portChannel.close();
    };
    const lost = (err: Error): void => {
      probed();
      reject(err);
    };
    const exchange = new RealmExchange(requestId, body !== null, lost, socket as SocketTimer);
    exchange.over.addEventListener('abort', () => {
      clearInterval(socket);
      signal.removeEventListener('abort', abort);
    });
    const abort = (): void => exchange.reset(signal.reason);
    signal.addEventListener('abort', abort);
    // Asked for with the request: waits for the realm that holds the port now, not for one that binds
    // it later and never hears this request.
    const unowned = navigator.locks.request(
      portName(port),
      { mode: 'shared', signal: accepted.signal },
      () => {},
    );
    unowned.catch(() => {}); // Accepted, or over, first.
    const probe = setTimeout(() => {
      unowned.then(
        () => exchange.reset(refused),
        () => {},
      );
    }, probeMs);
    exchange.onAccept = probed;
    exchange.onHead = (head) => {
      // A client that drops the response closes the connection.
      const answer = head.body ? exchange.receive(() => exchange.reset()) : null;
      const response = new Response(answer, {
        status: head.status,
        statusText: head.statusText,
        headers: head.headers as [string, string][],
      });
      if (!head.body) exchange.received();
      resolve(response);
    };
    portChannel.postMessage({
      requestId,
      realm: REALM,
      url,
      method,
      headers,
      body: body !== null,
    } satisfies OpenFrame);
    if (body) void exchange.send(body);
  });
}
