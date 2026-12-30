/**
 * The bytes of one connection between two sockets of the project, at a path or a port: frames over a
 * BroadcastChannel (ADR-0660, ADR-0707). The receiver grants room as its program's stream takes them,
 * so a sender holds back what a reader leaves. Loaded with the first connection, and imports nothing,
 * as `http/wire.ts`.
 */
import type { Duplex } from '@riftydev/io';
import type { Hold } from './port-registrations.ts';

/** One read of libuv's: the largest `'data'`. */
const READ = 65_536;
/** What a sender may have unread: Linux's default socket buffer, and of TCP what its kernel takes, about. */
const PATH_WINDOW = 212_992;
const PORT_WINDOW = 2.5 * 1024 * 1024;

const ERRNO = { ECANCELED: -125, ECONNRESET: -104, EPIPE: -32 };
type Code = keyof typeof ERRNO;

/** Between the ends of a connection. The server's `accept` opens it; `gone` is a closed descriptor. */
export type PipeFrame =
  | { readonly accept: string }
  | { readonly refuse: true }
  /** Who listens answers requests, and reads no bytes. */
  | { readonly http: true }
  | { readonly type: 'unseen'; readonly sent: number }
  /** Heard before, and what it said is lost: it is not let in twice. */
  | { readonly type: 'answered' }
  | { readonly type: 'again' }
  | { readonly data: Uint8Array }
  | { readonly read: number }
  | { readonly end: true }
  /** `at`: when (`PipeTools.order`). `took`: of a reader. */
  | { readonly gone: true; readonly reset: boolean; readonly at: number; readonly took?: Took }
  /** The client's last over the port's channel: the rest comes over the connection's. */
  | { readonly moved: true };

/** A last read: when, and what one of libuv's had room for still. */
interface Took {
  readonly at: number;
  readonly room: number;
}

/** The socket's side of it. */
export interface PipeLine {
  readonly socket: Duplex & { readonly connecting: boolean };
  /** Of its connection's channel. */
  readonly channel: string;
  readonly tcp: boolean;
  /** The async context of its handle; none of a server's end, whoever resumes it. */
  readonly frame: object | null;
  readonly refed: () => boolean;
  readonly activity: () => void;
  /** The program ended: the socket closes, and tells nobody. */
  readonly retire: () => void;
}

/** What a client says to be let in. */
export interface PipeKnock {
  readonly send: () => void;
  /** Of a client that is connected before its server answers; without it the client waits for that. */
  readonly pass?: ((frame: PipeFrame) => void) | undefined;
  readonly unseen: (sent: number) => void;
  readonly again: () => void;
  /** Of a client that waits. */
  readonly refused: Error;
  readonly stop: () => void;
}

/** What such a client sent, at its server: the kernel's backlog. */
export interface Inflow {
  /** What came, then what comes. */
  readonly take: (hear: (frame: PipeFrame) => void) => void;
  readonly stop: () => void;
}

export interface PipeTools {
  readonly realm: string;
  /** The realm's, whatever the program puts on the global. */
  readonly AbortController: new () => AbortController;
  readonly open: (name: string) => BroadcastChannel;
  readonly onRealmDeath: (realm: string, over: AbortSignal, died: () => void) => void;
  readonly takeHold: (hold: Hold) => () => void;
  /** Of the program the hold is of. */
  readonly onProgramEnd: (hold: Hold, end: () => void) => () => void;
  readonly inFrame: (
    frame: object | null,
    run: () => void,
    self: undefined,
    args: unknown[],
  ) => unknown;
  readonly bindFrame: <F extends (...args: never[]) => unknown>(run: F) => F;
  /** A turn of its own: what a listener throws there is the program's uncaught exception. */
  readonly turn: (run: () => void) => void;
  /** Behind the ticks and jobs of the event that runs, ahead of immediates and timers. */
  readonly pending: (run: () => void) => void;
  /** A handle's completion: a later turn. */
  readonly completion: (run: () => void) => void;
  readonly systemError: (syscall: string, code: string, errno: number) => Error;
  /** Grows: what one process did before another. */
  readonly order: () => number;
  readonly copy: (part: Uint8Array) => Uint8Array;
  readonly buffer: (bytes: Uint8Array) => Uint8Array;
  readonly peerEOF: (socket: Duplex) => void;
}

type Done = (error?: Error) => void;

export class Pipe {
  readonly #line: PipeLine;
  readonly #tools: PipeTools;
  readonly #window: number;
  #channel: BroadcastChannel | undefined;
  readonly #over: AbortController;
  readonly #release: () => void;
  readonly #forget: () => void;
  /** Until the server's answer. */
  #knock: PipeKnock | undefined;
  #inflow: Inflow | undefined;
  /** What came over the connection's channel before the client's `moved`. */
  #early: PipeFrame[] | undefined;
  #closed = false;
  /** A client that waits for its server says it later. */
  #closedAt: number | undefined;
  /** The server's words to a client of its own process, until the listener has had the connection. */
  #unsaid: PipeFrame[] | undefined;
  /** What the peer has room for. */
  #room: number;
  /** The parts the peer has not read, and when each went out: those of one write at once. */
  readonly #sent: { readonly at: number; readonly size: number }[] = [];
  #took: Took = { at: 0, room: 0 };
  #blocked: Done | undefined;
  readonly #unread: Uint8Array[] = [];
  /** Reading: the stream asked and has not said stop. What comes, an end too, waits for that. */
  #wants = false;
  /** A turn is on its way. */
  #due = false;
  /** Its FIN is under way: libuv does that before it reads on. */
  #ending = false;
  #peerEnded = false;
  #peerGone = false;
  /** The error of a connection reset by its peer. */
  #error: Code | undefined;
  /** It closes with a reset, not a FIN. */
  resets = false;

  private constructor(line: PipeLine, tools: PipeTools, server?: Hold['server']) {
    this.#line = line;
    this.#tools = tools;
    this.#room = this.#window = line.tcp ? PORT_WINDOW : PATH_WINDOW;
    this.#over = new tools.AbortController();
    const { socket, refed } = line;
    // As libuv's: a request under way (a connect, a write that waits for room) holds the process past
    // `unref()`; a handle does while it reads.
    const hold: Hold = {
      hasRef: () =>
        socket.connecting ||
        this.#blocked !== undefined ||
        (refed() && this.#wants && !this.#readEnded),
      kind: line.tcp ? 'TCPSocketWrap' : 'PipeWrap',
      server,
    };
    this.#release = tools.takeHold(hold);
    this.#forget = tools.onProgramEnd(hold, () => {
      this.#release();
      line.retire();
    });
    this.#channel = tools.open(line.channel);
    this.#channel.onmessage = ({ data }: MessageEvent<PipeFrame>) => {
      if (this.#early) this.#early.push(data);
      else this.#deliver(data);
    };
  }

  #deliver(frame: PipeFrame, met = true): void {
    this.#tools.turn(() => this.#run(() => this.#hear(frame, met)));
  }

  /** The end is told, though who has the bytes ahead of the stream (`Socket.tap`) may keep it back. */
  #ended = false;

  get #readEnded(): boolean {
    const { _readableState } = this.#line.socket as unknown as {
      _readableState: { ended: boolean };
    };
    return this.#ended || _readableState.ended;
  }

  #run(run: () => void): void {
    this.#tools.inFrame(this.#line.frame, run, undefined, []);
  }

  #fail(syscall: string, code: Code): Error {
    return this.#tools.systemError(syscall, code, ERRNO[code]);
  }

  /** The server's end. */
  static accept(
    line: PipeLine,
    tools: PipeTools,
    realm: string,
    inflow?: Inflow,
    server?: Hold['server'],
  ): Pipe {
    const pipe = new Pipe(line, tools, server);
    pipe.#watch(realm);
    // Another process may hear them while the listener runs.
    if (realm === tools.realm) pipe.#unsaid = [];
    pipe.#post({ accept: tools.realm });
    if (inflow) {
      pipe.#early = [];
      pipe.#inflow = inflow;
      inflow.take((frame) => pipe.#flow(frame));
    }
    return pipe;
  }

  /** The listener returned. A connection it reset was never made, for a client of its own process. */
  answer(): void {
    const unsaid = this.#unsaid ?? [];
    this.#unsaid = undefined;
    for (const frame of unsaid) this.#post(frame);
  }

  #flow(frame: PipeFrame): void {
    if (!('moved' in frame)) this.#deliver(frame, false);
    if (!('moved' in frame || 'gone' in frame)) return;
    this.#inflow?.stop();
    this.#inflow = undefined;
    for (const later of this.#early ?? []) this.#deliver(later);
    this.#early = undefined;
  }

  /** The client's end. */
  static dial(
    line: PipeLine,
    tools: PipeTools,
    knock: (lost: () => void) => PipeKnock,
    /** Of a client that waits. `http`: who listens answers requests, and this pipe is over. */
    done: (error?: Error, http?: true) => void,
  ): Pipe {
    const pipe = new Pipe(line, tools);
    pipe.#done = done;
    const words = knock(() => pipe.#run(() => pipe.#knock && pipe.#answer({ refuse: true })));
    pipe.#knock = words;
    words.send();
    return pipe;
  }

  #done: ((error?: Error, http?: true) => void) | undefined;

  #answer(frame: PipeFrame): void {
    const { pass, refused, unseen, again, stop } = this.#knock as PipeKnock;
    if ('type' in frame) {
      if (frame.type === 'again') again();
      else if (frame.type === 'unseen') unseen(frame.sent);
      else {
        // The server has the connection: its client leaves.
        const gone = { gone: true, reset: false, at: this.#tools.order() } as const;
        if (pass) pass(gone);
        else this.#channel?.postMessage(gone);
        this.#answer({ refuse: true });
      }
      return;
    }
    const accepted = 'accept' in frame;
    if (accepted) pass?.({ moved: true });
    stop();
    this.#knock = undefined;
    if (accepted) this.#watch(frame.accept);
    if (this.#closed) {
      if (accepted && !pass) this.#sayGone();
      this.#leave();
    } else if (pass) {
      // The kernel resets what waits in the backlog of a socket that closes.
      if (!accepted) this.#hear({ gone: true, reset: true, at: Number.POSITIVE_INFINITY });
    } else {
      if (!accepted) this.#leave();
      if ('refuse' in frame) this.#done?.(refused);
      else this.#done?.(undefined, accepted ? undefined : true);
    }
  }

  #watch(realm: string): void {
    this.#tools.onRealmDeath(realm, this.#over.signal, () =>
      this.#run(() =>
        this.#hear({ gone: true, reset: false, at: Number.POSITIVE_INFINITY }, !this.#early),
      ),
    );
  }

  #post(frame: PipeFrame): void {
    if (this.#knock) this.#knock.pass?.(frame);
    else if (this.#unsaid) this.#unsaid.push(frame);
    else this.#channel?.postMessage(frame);
  }

  #sayGone(): void {
    this.#closedAt ??= this.#tools.order();
    // libuv refuses a reset while a FIN is under way (`EINVAL`), and that one goes out.
    if (this.resets && this.#ending) {
      this.resets = false;
      this.#post({ end: true });
    }
    if (this.#unsaid && this.resets) this.#unsaid = [{ refuse: true }];
    else this.#post({ gone: true, reset: this.resets, at: this.#closedAt, took: this.#took });
  }

  /** `met: false`: of a client that never heard its server; its end is ahead of all that one said. */
  #hear(frame: PipeFrame, met = true): void {
    if (this.#knock) this.#answer(frame);
    else if (this.#closed) return;
    else if ('data' in frame) {
      this.#unread.push(frame.data);
      this.#turn();
    } else if ('read' in frame) {
      this.#room += frame.read;
      this.#sent.shift();
      if (this.#blocked) this.#line.activity();
      // A full socket is writable again with a quarter of that unread (`unix_writable`).
      if (this.#room >= this.#window * 0.75) this.#blocked?.();
    } else if ('end' in frame) {
      this.#peerEnded = true;
      this.#turn();
    } else if ('gone' in frame) {
      // Closed with bytes of ours unread: a reset too. TCP hears one behind a FIN as a broken pipe,
      // and what goes out past the close brings that.
      const { tcp, socket } = this.#line;
      // A read of libuv's takes all that has come, up to its size; here it is a part.
      let { at: read, room } = frame.took ?? { at: 0, room: 0 };
      const unread = this.#sent.find(({ at, size }) => {
        room -= size;
        return at > read || room < 0;
      });
      const first = met ? unread?.at : undefined;
      const after = first !== undefined && first > frame.at;
      const late = tcp && after;
      if (frame.reset || (first !== undefined && (tcp || !after)))
        this.#error = tcp && (this.#peerEnded || (late && !frame.reset)) ? 'EPIPE' : 'ECONNRESET';
      this.#peerGone = this.#peerEnded = true;
      // The first write past the close brings a reset, the next one fails by it: its bytes are lost.
      // Past a reset the first one does.
      const reset = frame.reset || (tcp && first !== undefined && !late);
      const last = this.#sent.at(-1)?.at ?? 0;
      // A Unix socket's fails itself: the kernel knows of the close.
      const past = tcp
        ? reset
          ? last > frame.at
          : late && first !== last
        : met && last > frame.at;
      if (past) {
        const error = this.#fail('write', tcp && reset ? (this.#error as Code) : 'EPIPE');
        if (this.#blocked) this.#blocked(error);
        else socket.destroy(error);
      }
      this.#turn();
    }
  }

  /** What the loop has for this socket next: one callback of libuv's. */
  #event(): (() => void) | undefined {
    const { socket } = this.#line;
    if (socket.destroyed || this.#ending) return;
    if (this.#wants && !this.#readEnded) {
      if (this.#unread.length > 0) return () => this.#take();
      if (this.#peerEnded)
        return () => {
          if (this.#error === 'ECONNRESET') socket.destroy(this.#fail('read', this.#error));
          else {
            this.#ended = true;
            this.#tools.peerEOF(socket);
          }
        };
    }
    if (this.#peerGone && this.#blocked)
      return () => this.#blocked?.(this.#fail('write', this.#writeError ?? 'EPIPE'));
  }

  #turn(): void {
    try {
      this.#event()?.();
    } finally {
      this.#later(); // A listener that threw stops nothing, where the program goes on.
    }
  }

  /** The rest, each in a turn of its own: ticks and promise jobs run between. */
  #later(): void {
    if (this.#due || !this.#event()) return;
    this.#due = true;
    this.#tools.completion(() =>
      this.#run(() => {
        this.#due = false;
        this.#turn();
      }),
    );
  }

  #take(): void {
    const bytes = this.#unread.shift() as Uint8Array;
    this.#line.activity();
    this.#took = { at: this.#tools.order(), room: READ - bytes.length };
    this.#post({ read: bytes.length });
    this.#wants = this.#line.socket.push(this.#tools.buffer(bytes));
  }

  read(): void {
    this.#wants = true;
    this.#later();
  }

  /** Of a write to a peer that is gone. TCP tells it by a reset: the write that asks for it goes well. */
  get #writeError(): Code | undefined {
    return this.#line.tcp ? this.#error : 'EPIPE';
  }

  write(bytes: Uint8Array, cb: Done, from = 0): void {
    if (this.#peerGone) {
      const code = this.#writeError;
      this.#error ??= 'EPIPE';
      cb(code && this.#fail('write', code));
      return;
    }
    let sent = from;
    const at = this.#tools.order();
    while (this.#room > 0 && sent < bytes.length) {
      const part = Math.min(this.#room, bytes.length - sent, READ);
      this.#room -= part;
      this.#sent.push({ at, size: part });
      // A clone carries the whole buffer under a view.
      this.#post({ data: this.#tools.copy(bytes.subarray(sent, sent + part)) });
      sent += part;
    }
    this.#line.activity();
    if (sent === bytes.length) {
      cb();
      return;
    }
    // In the writer's async context, whoever makes the room.
    this.#blocked = this.#tools.bindFrame((error?: Error) => {
      this.#blocked = undefined;
      if (error) cb(error);
      else this.write(bytes, cb, sent);
    });
  }

  /** The program's FIN. */
  final(cb: Done): void {
    this.#ending = true;
    this.#tools.pending(() => {
      this.#ending = false;
      if (!this.#closed) this.#post({ end: true });
      cb();
      this.#run(() => this.#later());
    });
  }

  /** Of a closed socket: whether a write waited for room, and has heard that it will not get it. */
  cancel(): boolean {
    if (!this.#blocked) return false;
    this.#blocked(this.#fail('write', 'ECANCELED'));
    return true;
  }

  destroy(): void {
    this.#sayGone();
    this.#closed = true;
    this.#release();
    // Its server's answer is on its way: that one may have to be told once more, or still.
    if (!this.#knock) this.#leave();
  }

  #leave(): void {
    this.#closed = true;
    this.answer();
    this.#over.abort();
    this.#release();
    this.#forget();
    this.#inflow?.stop();
    this.#unread.length = 0;
    this.#channel?.close();
    this.#channel = undefined;
  }
}
