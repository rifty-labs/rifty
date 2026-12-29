/**
 * One HTTP exchange between two realms of a project (ADR-0180, ADR-0676): the request goes out on the
 * port's channel; the owner answers on the exchange's own channel, where every later frame goes.
 * Each side sends one body and receives one, so the body frames need no direction. A sender is at
 * most a window ahead of the reader's `pull`s: the backpressure of both bodies.
 */
import {
  hasPortTable,
  openHostBroadcastChannel,
  ownTarget,
  ownsPort,
  portBind,
  registerSocketEnd,
} from '@riftydev/io';
import { AbortController } from '@riftydev/io/internal/web-classes';
import type { Inflow, PipeFrame } from '../pipe.ts';
import {
  type PortAnswer,
  type PortHead,
  type PortRequest,
  arriving,
  askHandler,
  isInterim,
  responseOf,
} from '../port-exchange.ts';
import {
  type ConnectionEnds,
  type PortHandler,
  acceptOf,
  bridgeHold,
  connectionClosed,
  holdLoop,
} from '../port-registrations.ts';
import { channelNameFor } from '../ws/channel.ts';
import {
  LAST_FRAMES_MS,
  REALM,
  holdPort,
  holdRealm,
  onRealmDeath,
  portHolder,
  realmAlive,
  realmIsHeld,
} from './realm-life.ts';

type HeaderPairs = readonly (readonly [string, string])[];

interface OpenFrame {
  readonly requestId: string;
  readonly realm: string;
  readonly url: string;
  readonly method: string;
  /** As `PortRequest`'s; with it the client takes a `head` of `1xx` too. */
  readonly target?: string | undefined;
  readonly headers: HeaderPairs;
  /** The request has a body: it follows on the exchange's channel. */
  readonly body: boolean;
}

/** Asks to be let in with bytes (ADR-0707): the owner accepts, or tells that it answers requests. */
interface ConnectFrame {
  readonly connection: string;
  readonly realm: string;
  readonly from: ConnectionEnds;
  /** `PassedFrame`s follow. */
  readonly early: boolean;
  /** Whom it connected to (`portBind`): another `listen` there does not hear it. */
  readonly bind: number;
}

/** From a client that its server did not answer yet. */
interface PassedFrame {
  readonly to: string;
  readonly frame: PipeFrame;
}

type PortFrame = OpenFrame | ProbeFrame | ConnectFrame | PassedFrame;

/** Asks the port's owner of an exchange it did not accept yet: `unseen` where it took the port over. */
interface ProbeFrame {
  readonly probe: string;
  /** How many times the request was sent. */
  readonly sent: number;
}

type ExchangeFrame =
  /** The port's owner took the request: tells a slow handler from a port nobody owns. */
  | { readonly type: 'accept'; readonly realm: string }
  /** To a probe: the owner heard no such request, unless its `accept` is on its way. */
  | { readonly type: 'unseen'; readonly sent: number }
  /** The realm that has the port now heard the request before it had it: another may have run it. */
  | { readonly type: 'again' }
  | {
      readonly type: 'head';
      readonly status: number;
      readonly statusText: string;
      readonly headers: HeaderPairs;
      readonly body: boolean;
    }
  /** The reader took so many bytes. */
  | { readonly type: 'pull'; readonly bytes: number }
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
/**
 * Sent ahead of the reader, as Node's kernel takes about 2.6 MB for it: a program that gave a smaller
 * answer is done, and its process may end.
 */
const WINDOW_BYTES = 2.5 * 1024 * 1024;

// Now: a program may put a clock of its own in their place (a test's fake timers).
const { setTimeout: hostTimeout, clearTimeout: clearHostTimeout } = globalThis;

export const portName = (port: number): string =>
  channelNameFor(`ws://loopback-port.local:${port}/__rifty_loopback`);
/** Also of a connection's bytes, at a port or a path. */
export const exchangeName = (requestId: string): string => `rifty:loopback:${requestId}`;

const randomId = (): string => Math.random().toString(36).slice(2);

function hangUp(): Error {
  return Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' });
}

/** libuv's, of a connection its server never accepted. */
function connectionReset(): Error {
  const fields = { errno: -104, code: 'ECONNRESET', syscall: 'read' };
  return Object.assign(new Error('read ECONNRESET'), fields);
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
  /** The server's connection, which can outlive both: a head went out alone. */
  #serving: boolean;
  #source: ReadableStreamDefaultReader<Uint8Array> | undefined;
  #sink: ReadableStreamDefaultController<Uint8Array> | undefined;
  /** The peer's chunks its reader has not asked for yet. */
  readonly #inbox: Uint8Array[] = [];
  /** The error behind what came: the reader first gets that. */
  #broken: Error | undefined;
  /** The reader waits for a chunk. */
  #arrived: (() => void) | undefined;
  /** Bytes the peer's reader has room for. */
  #credits = 0;
  #credited: (() => void) | undefined;
  onAccept: ((realm: string) => void) | undefined;
  onUnseen: ((sent: number) => void) | undefined;
  onAgain: (() => void) | undefined;
  onHead: ((head: Extract<ExchangeFrame, { type: 'head' }>) => void) | undefined;

  /** The client's socket on its event loop: held while it sends or waits, not while its reader is behind. */
  readonly #socket: SocketTimer | undefined;
  /**
   * The client's word that its program ended: `exit()` parks the thread, whose locks go 2 s later. Not
   * the server's: an answer given right before may still be on its way out, and goes out as the thread
   * is ended. Not without a table of ports: there programs share a realm, and nothing parks.
   */
  readonly #forget: (() => void) | undefined;
  #waiting = true;
  readonly #refed: () => boolean;

  /** `lost`: the connection ended with this error before both halves did. */
  constructor(
    requestId: string,
    sending: boolean,
    lost: (err: Error) => void,
    socket?: SocketTimer,
    refed = () => true,
  ) {
    this.#refed = refed;
    this.#serving = socket === undefined;
    this.#sending = sending;
    this.#lost = lost;
    this.#socket = socket;
    if (socket && hasPortTable())
      this.#forget = registerSocketEnd(() => this.post({ type: 'reset' }));
    this.#channel = openHostBroadcastChannel(exchangeName(requestId));
    ownTarget(this.#channel).addEventListener('message', this.#onMessage);
  }

  /** Aborts when the connection is over, however it ended. */
  get over(): AbortSignal {
    return this.#over.signal;
  }

  post(frame: ExchangeFrame): void {
    if (!this.#over.signal.aborted) this.#channel.postMessage(frame);
  }

  /** The peer's reader is there. */
  opened(): void {
    this.#credits += WINDOW_BYTES;
    this.#credited?.();
  }

  /** The server's connection closed; `broken`: with the rest of an upload it did not read. */
  served(broken: boolean): void {
    this.#serving = false;
    if (broken && this.#receiving) this.reset();
    else this.#finish();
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
        pull: async () => {
          if (this.#broken) return this.#fail();
          while (this.#sink && this.#inbox.length === 0 && this.#receiving) {
            this.#hold(true);
            await new Promise<void>((resolve) => {
              this.#arrived = resolve;
            });
          }
          if (this.#broken) return;
          const chunk = this.#inbox.shift();
          if (chunk) {
            this.#hold(false);
            this.post({ type: 'pull', bytes: chunk.byteLength });
            this.#sink?.enqueue(chunk);
          }
          if (!this.#receiving && this.#inbox.length === 0) {
            this.#sink?.close();
            this.#sink = undefined;
          }
        },
        cancel: () => {
          this.#sink = undefined;
          this.#inbox.length = 0;
          this.#arrived?.();
          // All of it is here: the peer sends no more.
          if (this.#receiving) cancelled();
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
          // Exact copy: cloning a view sends its whole ArrayBuffer (a pooled Buffer: the slab).
          const data = new Uint8Array(value.subarray(offset, offset + MAX_CHUNK_BYTES));
          this.#credits -= data.byteLength;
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
    if (this.#sending || (waiting && this.#refed())) this.#socket?.ref?.();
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
    if (!this.#sending && !this.#receiving && !this.#serving) this.#close();
    else this.#hold(this.#waiting);
  }

  #end(err: Error): void {
    if (this.#over.signal.aborted) return;
    this.#close();
    // A body that is here in full is read to its end.
    const sink = this.#sink;
    for (const chunk of this.#inbox.splice(0)) sink?.enqueue(chunk);
    if (this.#receiving) this.#broken = err;
    else {
      sink?.close();
      this.#sink = undefined;
    }
    this.#fail();
    this.#arrived?.();
    this.#lost(err);
    this.#stopSending();
  }

  #fail(): void {
    if (!this.#broken || !this.#sink || this.#sink.desiredSize !== MAX_CHUNK_BYTES) return;
    this.#sink.error(this.#broken);
    this.#sink = undefined;
  }

  #close(): void {
    if (this.#over.signal.aborted) return;
    this.#over.abort();
    this.#forget?.();
    this.#channel.removeEventListener('message', this.#onMessage);
    this.#channel.close();
  }

  #onMessage = (event: MessageEvent): void => {
    const frame = event.data as ExchangeFrame;
    switch (frame.type) {
      case 'accept':
        this.opened();
        this.onAccept?.(frame.realm);
        this.#hold(this.#waiting);
        break;
      case 'unseen':
        this.onUnseen?.(frame.sent);
        break;
      case 'again':
        this.onAgain?.();
        break;
      case 'head':
        this.onHead?.(frame);
        break;
      case 'pull':
        this.#credits += frame.bytes;
        this.#credited?.();
        break;
      case 'chunk':
        if (this.#sink) this.#inbox.push(frame.data);
        this.#arrived?.();
        break;
      case 'end':
        this.received();
        this.#arrived?.();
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

/** What other realms sent to a port since this one's `listen`, which has yet to have it. */
interface Backlog {
  readonly channel: BroadcastChannel;
  readonly frames: PortFrame[];
}
const backlogs = new Map<number, Backlog>();

/** `answered`: another realm serves `port` already. It is asked as often as `ask` is called. */
export function openBacklog(
  port: number,
  answered: () => void,
): { readonly ask: () => void; readonly settled: () => void } {
  const probe = randomId();
  const channel = openHostBroadcastChannel(portName(port));
  const frames: Backlog['frames'] = [];
  ownTarget(channel).onmessage = ({ data }) => void frames.push(data);
  backlogs.set(port, { channel, frames });
  const answers = openHostBroadcastChannel(exchangeName(probe));
  ownTarget(answers).onmessage = answered;
  return {
    ask: () => channel.postMessage({ probe, sent: 0 } satisfies ProbeFrame),
    settled: () => answers.close(),
  };
}

/** The port is not served after all. */
export function dropBacklog(port: number): void {
  backlogs.get(port)?.channel.close();
  backlogs.delete(port);
}

/** A bound port answers the other realms until the returned teardown. */
export function serveSiblingRealms(port: number, handler: PortHandler): () => void {
  const backlog = backlogs.get(port);
  backlogs.delete(port);
  const channel = backlog?.channel ?? openHostBroadcastChannel(portName(port));
  let open = true;
  // What was heard before is answered before: a client that hears `unseen` was not heard.
  let heard: Promise<unknown> = Promise.resolve();
  const inflows = new Map<string, (frame: PipeFrame) => void>();
  // Past the server's `close()` it brings what its connections still send here.
  const shut = (): void => {
    if (!open && inflows.size === 0) channel.close();
  };
  const inflowOf = (connection: string): Inflow => {
    const came: PipeFrame[] = [];
    inflows.set(connection, (frame) => came.push(frame));
    return {
      take(hear): void {
        inflows.set(connection, hear);
        for (const frame of came.splice(0)) hear(frame);
      },
      stop(): void {
        inflows.delete(connection);
        shut();
      },
    };
  };
  const connect = async (
    { connection, realm, from }: ConnectFrame,
    inflow: Inflow | undefined,
  ): Promise<void> => {
    await holdRealm();
    const accept = acceptOf(handler);
    if (open && (await accept?.(connection, realm, from, inflow))) return;
    inflow?.stop();
    postOnce(connection, open && !accept ? { http: true } : { refuse: true });
  };
  const failed = (connection: string, inflow: Inflow | undefined, error: unknown): void => {
    inflow?.stop();
    postOnce(connection, { refuse: true });
    setTimeout(() => {
      throw error;
    });
  };
  ownTarget(channel).onmessage = ({ data }: MessageEvent<PortFrame>) => {
    if ('to' in data) {
      inflows.get(data.to)?.(data.frame);
      return;
    }
    // The thread of an ended process may run on: the port is another's.
    if (!open || !ownsPort(port)) return;
    // A `listen` asks with `sent: 0`: closed by then, this server refuses none.
    if ('probe' in data) {
      void heard.then(() => {
        if (open || data.sent > 0) void unseen(data);
      });
    } else if ('connection' in data) {
      if (data.bind !== portBind(port)) return;
      const inflow = data.early ? inflowOf(data.connection) : undefined;
      heard = heard
        .then(() => connect(data, inflow))
        .catch((error) => failed(data.connection, inflow, error));
    } else void answer(data, handler);
  };
  // The port's last owner may have run a request kept here. Its `accept` went out in the turn that heard
  // the request, so before the lock that gave the port away: the client has it, or it is on its way.
  const kept = new Set<string>();
  for (const frame of backlog?.frames ?? []) {
    if ('probe' in frame) {
      if (!kept.has(frame.probe)) void unseen(frame);
    } else if (!('to' in frame)) {
      const id = 'connection' in frame ? frame.connection : frame.requestId;
      kept.add(id);
      postOnce(id, { type: 'again' });
    }
  }
  const release = holdPort(port);
  return () => {
    open = false;
    shut();
    release();
  };
}

const clients = new Map<number, { readonly channel: BroadcastChannel; requests: number }>();

/**
 * A port's channel, one for all requests of this realm it has not accepted yet: each hears the
 * others', so one per request costs their square (500 modules of a page: twice the time).
 */
function portClient(port: number): {
  post(frame: PortFrame): void;
  close(): void;
} {
  const shared = clients.get(port) ?? {
    channel: openHostBroadcastChannel(portName(port)),
    requests: 0,
  };
  clients.set(port, shared);
  shared.requests++;
  let open = true;
  return {
    post: (frame) => shared.channel.postMessage(frame),
    close: () => {
      if (!open) return;
      open = false;
      if (--shared.requests > 0) return;
      clients.delete(port);
      shared.channel.close();
    },
  };
}

/**
 * A client's first frame to the server of a port, which `holds` it: said again only where that one tells
 * that it never heard it (ADR-0671), and `letGo` once the port is another's. It asks when told to.
 */
export function knockAtPort(
  port: number,
  id: string,
  frame: OpenFrame | ConnectFrame,
  holds: () => boolean | Promise<boolean>,
  letGo: () => void,
  table = hasPortTable(),
) {
  const channel = portClient(port);
  let open = true;
  let sent = 0;
  let waits: ReturnType<typeof hostTimeout> | undefined;
  const frames: PortFrame[] = [frame];
  const send = (): void => {
    if (!open) return;
    sent++;
    for (const each of frames) channel.post(each);
  };
  return {
    send,
    /** Behind the first one, each time that is sent. */
    also(next: PassedFrame): void {
      frames.push(next);
      channel.post(next);
    },
    /** `false`: the port is another's by now. */
    async ask(): Promise<boolean> {
      const held = await holds();
      if (waits !== undefined) return true;
      if (!held) letGo();
      else if (open) channel.post({ probe: id, sent });
      return held;
    },
    async unseen(of: number): Promise<void> {
      // It had heard this one, or that is to an earlier one.
      if (!open || waits !== undefined || of !== sent) return;
      // Its run has the port from `listen` on, but never heard it.
      if (!table || !(await holds())) letGo();
      else send();
    },
    /** Who has the port now heard it before it had it: the last one may have let it in. */
    again(wanted = () => true): void {
      clearHostTimeout(waits);
      // For the delivery of an `accept` alone: it was sent before the port was let go.
      waits = hostTimeout(() => {
        waits = undefined;
        if (open && wanted()) send();
      }, LAST_FRAMES_MS);
    },
    stop(): void {
      open = false;
      clearHostTimeout(waits);
      channel.close();
    },
  };
}

/** Posts frames of a connection this side holds no channel of. */
export function postOnce(requestId: string, ...frames: (ExchangeFrame | PipeFrame)[]): void {
  const channel = openHostBroadcastChannel(exchangeName(requestId));
  for (const frame of frames) channel.postMessage(frame);
  channel.close();
}

async function unseen({ probe, sent }: ProbeFrame): Promise<void> {
  // Behind the `accept` of a request that came first.
  await holdRealm();
  postOnce(probe, { type: 'unseen', sent });
}

async function answer(frame: OpenFrame, handler: PortHandler): Promise<void> {
  // The process stays until the answer is out; past it the open connection holds what Node's does.
  const out = holdLoop(undefined, '');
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
  const head = ({ status, statusText, headers }: PortHead, body: boolean): void =>
    exchange.post({ type: 'head', status, statusText, headers: [...headers], body });
  const { url, method, headers, target } = frame;
  const interim = target === undefined ? undefined : (early: PortHead) => head(early, false);
  const { signal } = connection;
  let request: PortRequest | undefined;
  try {
    // Awaits nothing before the handler: called in a promise job, `res.end(x, () => process.exit())`
    // loses the answer, the thread's end cuts that job.
    if (!realmIsHeld) await holdRealm();
    exchange.post({ type: 'accept', realm: REALM });
    exchange.opened();
    onRealmDeath(frame.realm, exchange.over, () => exchange.reset());
    request = arriving({ url, method, headers, body, signal, target, interim });
    bridgeHold.set(request, out);
    const answer = await askHandler(handler, request);
    head(answer, answer.body !== null);
    await exchange.send(answer.body);
  } catch (err) {
    exchange.reset(err);
  } finally {
    out();
    // The client may leave until then.
    const closed = request && connectionClosed.get(request);
    await closed;
    // A raw `net.Server`'s handler has none to wait for: it may read on.
    exchange.served(closed !== undefined);
  }
}

/**
 * The client. Where no realm held the port as it asked: `refused`; without a table of ports
 * (ADR-0671) one that has just begun to listen may still accept within `probeMs`. A realm that holds
 * it is waited for without a clock, as a connection in the kernel's backlog is; one that lets go or
 * dies before it accepts resets it. A lost connection rejects, or errors the response's body.
 * `table`: whether the server's realm has the table of ports too. `refed`: whether the socket holds the
 * process once its server has the request.
 */
export async function askSiblingRealm(
  port: number,
  { url, method, target, headers, body, signal, interim }: PortRequest,
  probeMs: number,
  refused: Error,
  table = hasPortTable(),
  refed?: () => boolean,
): Promise<PortAnswer> {
  // The connection on this process's event loop, from the start; its clock asks who is there.
  let ask = async (): Promise<void> => {};
  let failed = (_err: unknown): void => {};
  const socket = setInterval(() => void ask().catch((err) => failed(err)), probeMs);
  let holder: number;
  try {
    [holder] = await Promise.all([portHolder(port, table), holdRealm()]);
    signal.throwIfAborted();
    if (table) {
      if (holder === 0) throw refused;
      if (portBind(port) !== holder) throw connectionReset();
    }
  } catch (err) {
    clearInterval(socket);
    throw err;
  }
  return new Promise((resolve, reject) => {
    const requestId = randomId();
    let broken = false;
    let owner: string | undefined;
    const lost = (err: Error): void => {
      broken = true;
      knock.stop();
      reject(err);
    };
    const exchange = new RealmExchange(
      requestId,
      body !== null,
      lost,
      socket as SocketTimer,
      refed,
    );
    exchange.over.addEventListener('abort', () => clearInterval(socket));
    // After the answer too: the server's connection ends with the client's.
    const abort = (): void => {
      if (broken) return;
      if (exchange.over.aborted) postOnce(requestId, { type: 'reset' });
      else if (owner !== undefined) exchange.reset(signal.reason);
      else {
        // Its server has the request before it and hears of the end once it accepts.
        reject(signal.reason);
        (socket as SocketTimer).unref?.();
      }
    };
    signal.addEventListener('abort', abort, { once: true });
    failed = (err) => exchange.reset(err);
    const gone = (error: Error, still: () => boolean): void => {
      setTimeout(() => still() && exchange.reset(error), LAST_FRAMES_MS);
    };
    const knock = knockAtPort(
      port,
      requestId,
      { requestId, realm: REALM, url, method, target, headers: [...headers], body: body !== null },
      async () => (await portHolder(port, table)) === holder,
      () => gone(connectionReset(), () => owner === undefined),
      table,
    );
    // The locks tell who is there, not the clock: that one only asks. No waiting request for a lock:
    // Node 24.16 grants none when the thread that holds it is terminated.
    ask = async () => {
      if (owner !== undefined) {
        if (!(await realmAlive(owner))) gone(hangUp(), () => true);
      } else if (holder === 0) exchange.reset(refused);
      else await knock.ask();
    };
    exchange.onAccept = (realm) => {
      owner = realm;
      knock.stop();
      if (signal.aborted) exchange.reset(signal.reason);
    };
    exchange.onUnseen = (of) => void knock.unseen(of);
    exchange.onAgain = () =>
      knock.again(() => {
        if (!exchange.over.aborted && signal.aborted) exchange.reset(signal.reason);
        return !exchange.over.aborted;
      });
    exchange.onHead = (head) => {
      if (interim && isInterim(head.status)) return void interim(head);
      // A client that drops the response closes the connection.
      const answer = head.body ? exchange.receive(() => exchange.reset()) : null;
      if (!head.body) exchange.received();
      resolve({ ...head, body: answer });
    };
    knock.send();
    if (body) void exchange.send(body);
  });
}

type Asked = Parameters<typeof askSiblingRealm>;

/**
 * `askSiblingRealm` for a client that has fetch's classes. `onHead`: the answer's headers as sent, before
 * it resolves: a page's `Response` drops `Set-Cookie`.
 */
export async function requestSiblingRealm(
  port: Asked[0],
  request: Asked[1],
  probeMs: Asked[2],
  refused: Asked[3],
  table?: Asked[4],
  refed?: Asked[5],
  onHead?: (headers: HeaderPairs) => void,
): Promise<Response> {
  const answer = await askSiblingRealm(port, request, probeMs, refused, table, refed);
  onHead?.([...answer.headers]);
  return responseOf(answer);
}
