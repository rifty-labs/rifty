/**
 * Unix-domain sockets of one project (ADR-0660). The name is an entry of the project's file system,
 * so a second bind, a stale file, `rename` and another project's same path need nothing here. The
 * bytes go over a BroadcastChannel per connection. The receiver grants room as its program's stream
 * takes them, so a sender holds back what a reader leaves; `realm-life.ts` tells a killed peer.
 */
import {
  Buffer,
  Duplex,
  NotImplementedError,
  addAbortSignal,
  deferTask,
  deferTick,
  openHostBroadcastChannel,
  registerSocketEnd,
  socketFiles,
  unpooledCopy,
} from '@riftydev/io';
import {
  asyncContext,
  bindFrame,
  clearTimeout,
  runInFrame,
  setTimeout,
} from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
import { REALM, REALM_LOCKS, holdRealm, onRealmDeath } from './cross-realm/realm-life.ts';
import {
  handleCompletion,
  loopTask,
  peerEOF,
  responseTick,
  socketClosedBeforeConnectionError,
  timerDuration,
} from './http/client-socket.ts';
import { holdLoop } from './registry.ts';

/** Linux's default socket buffer (`net.core.wmem_default`): what a sender may have unread. */
const WINDOW = 212_992;
/** A full socket is writable again with a quarter of that unread (`unix_writable`). */
const WRITABLE = (WINDOW * 3) / 4;
/** One read of libuv's: the largest `'data'`. */
const READ = 65_536;
/** `sun_path`. */
const PATH_BYTES = 108;

/** Over a connection's channel. The server's `accept` opens it; `gone` is a closed descriptor. */
type Frame =
  | { readonly accept: string }
  | { readonly refuse: true }
  | { readonly data: Uint8Array }
  | { readonly read: number }
  | { readonly end: true }
  | { readonly gone: true };

/** Over the channel of a realm that listens. */
interface Knock {
  readonly to: string;
  readonly connection: string;
  readonly realm: string;
}

const ERRORS: Record<string, readonly [errno: number, text: string]> = {
  EACCES: [-13, 'permission denied'],
  EADDRINUSE: [-98, 'address already in use'],
  ECANCELED: [-125, 'operation canceled'],
  ECONNREFUSED: [-111, 'connection refused'],
  ECONNRESET: [-104, 'connection reset by peer'],
  EINVAL: [-22, 'invalid argument'],
  ELOOP: [-40, 'too many symbolic links encountered'],
  ENOENT: [-2, 'no such file or directory'],
  ENOTDIR: [-20, 'not a directory'],
  EPIPE: [-32, 'broken pipe'],
};

const systemError = (syscall: string, code: string, address?: string): Error =>
  Object.assign(new Error(`${syscall} ${code}${address === undefined ? '' : ` ${address}`}`), {
    errno: ERRORS[code]?.[0],
    code,
    syscall,
    ...(address === undefined ? {} : { address }),
  });

/** `uvExceptionWithHostPort`: a pipe's port is -1. */
const listenError = (code: string, address: string): Error =>
  Object.assign(new Error(`listen ${code}: ${ERRORS[code]?.[1] ?? code} ${address}`), {
    code,
    errno: ERRORS[code]?.[0],
    syscall: 'listen',
    address,
    port: -1,
  });

const knocksName = (realm: string): string => `rifty:sockets:${realm}`;

function files(feature: string) {
  if (!socketFiles || typeof BroadcastChannel === 'undefined' || !REALM_LOCKS)
    throw new NotImplementedError(
      feature,
      'a path socket needs the runtime file system, BroadcastChannel and Web Locks',
    );
  registerSocketEnd(closePaths);
  return socketFiles;
}

function checkPath(feature: string, path: string): boolean {
  if (path.startsWith('\0'))
    throw new NotImplementedError(`${feature}.abstract`, 'no abstract sockets; listen on a file');
  return !path.includes('\0') && Buffer.byteLength(path) <= PATH_BYTES;
}

/** `net.js` `writeAfterFIN`. */
function writeAfterFIN(
  this: PathSocket,
  chunk: unknown,
  encoding?: string | (() => void),
  cb?: (error?: Error | null) => void,
): boolean {
  if (!this.writableEnded) return Duplex.prototype.write.call(this, chunk, encoding as string, cb);
  const error = Object.assign(new Error('This socket has been ended by the other party'), {
    code: 'EPIPE',
  });
  const done: typeof cb = typeof encoding === 'function' ? encoding : cb;
  if (typeof done === 'function') deferTick(() => done(error));
  this.destroy(error);
  return false;
}

export interface PathSocketOptions {
  readonly allowHalfOpen?: boolean;
  readonly highWaterMark?: number;
}

/** This realm's open connections. */
const open = new Set<PathSocket>();

export class PathSocket extends Duplex {
  connecting = true;
  timeout = 0;
  bytesRead = 0;
  readonly remoteAddress = undefined;
  readonly remoteFamily = undefined;
  readonly remotePort = undefined;
  readonly localAddress = undefined;
  readonly localPort = undefined;
  readonly #name: string;
  #channel: BroadcastChannel | undefined;
  readonly #over = new AbortController();
  #programOver = false;
  readonly #closed: (() => void) | undefined;
  #ref = true;
  #release: (() => void) | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #written = 0;
  /** What the peer has room for. */
  #room = 0;
  #blocked: ((error?: Error) => void) | undefined;
  readonly #unread: Uint8Array[] = [];
  /** Reading: the stream asked and has not said stop. What comes, an end too, waits for that. */
  #wants = false;
  /** A turn is on its way. */
  #due = false;
  #peerEnded = false;
  #peerGone = false;
  /** Gone with bytes of ours unread. */
  #reset = false;
  #hear = (frame: Frame): void => this.#receive(frame);
  /** Its handle's async context, where it closes: of the `connect()`, none for a server's end. */
  #frame = asyncContext.c;

  constructor(name: string, options: PathSocketOptions = {}, closed?: () => void) {
    const { allowHalfOpen = false, highWaterMark } = options;
    super({ allowHalfOpen, highWaterMark, emitClose: false } as object);
    this.#name = name;
    this.#closed = closed;
    if (!allowHalfOpen) this.once('end', () => Object.assign(this, { write: writeAfterFIN }));
  }

  #open(): void {
    open.add(this);
    // As libuv's: a request under way (a connect, a write that waits for room) holds the process past
    // `unref()`; a handle does while it reads.
    this.#release = holdLoop(
      () =>
        this.connecting ||
        this.#blocked !== undefined ||
        (this.#ref && this.#wants && !this._readableState.ended),
      'PipeWrap',
    );
    const channel = openHostBroadcastChannel(this.#name);
    this.#channel = channel;
    // A listener that throws is the program's uncaught exception, not the channel's.
    channel.onmessage = ({ data }: MessageEvent<Frame>) => deferTask(() => this.#hear(data));
  }

  #post(frame: Frame): void {
    this.#channel?.postMessage(frame);
  }

  /** The server's end. */
  accept(realm: string): this {
    // As Node's handle: in no async context, whoever resumes it.
    this.#frame = null;
    this.#next = runInFrame(null, bindFrame, undefined, [this.#next]) as () => void;
    this.#open();
    this.connecting = false;
    this.#room = WINDOW;
    this.#watch(realm);
    this.#post({ accept: REALM });
    this.read(0);
    return this;
  }

  /** The client's end: knocks at `socket`, `<realm>.<n>`. */
  connect(socket: string, address: string): void {
    const [realm = ''] = socket.split('.');
    // As Node's handle: in the async context of the `connect()`.
    this.#hear = bindFrame(this.#hear);
    this.#next = bindFrame(this.#next);
    this.#open();
    const answered = new AbortController();
    this.#answered = (accepted) => {
      this.#answered = undefined;
      answered.abort();
      // Left while the server answered: it hears so now.
      if (this.destroyed) this.#leave();
      else if (accepted === undefined)
        this.destroy(systemError('connect', 'ECONNREFUSED', address));
      else {
        this.connecting = false;
        this.#room = WINDOW;
        this.#watch(accepted);
        this.#activity();
        this.emit('connect');
        this.emit('ready');
        if (!this.destroyed && this._readableState.flowing !== false) this.read(0);
      }
    };
    onRealmDeath(realm, answered.signal, () => this.#hear({ refuse: true }));
    void holdRealm().then(() => {
      const knocks = openHostBroadcastChannel(knocksName(realm));
      knocks.postMessage({ to: socket, connection: this.#name, realm: REALM } satisfies Knock);
      knocks.close();
    });
  }
  /** Set while the server's answer is out: only then can it hear of a close. */
  #answered: ((realm: string | undefined) => void) | undefined;

  #watch(realm: string): void {
    onRealmDeath(realm, this.#over.signal, () => this.#hear({ gone: true }));
  }

  #receive(frame: Frame): void {
    if ('accept' in frame || 'refuse' in frame) {
      this.#answered?.('accept' in frame ? frame.accept : undefined);
      return;
    }
    if (this.destroyed) return;
    if ('data' in frame) {
      this.#unread.push(frame.data);
      this.#turn();
    } else if ('read' in frame) {
      this.#room += frame.read;
      this.#activity();
      if (this.#room >= WRITABLE) this.#blocked?.();
    } else if ('end' in frame) {
      this.#peerEnded = true;
      this.#turn();
    } else {
      this.#peerGone = this.#peerEnded = true;
      this.#reset = this.#room < WINDOW;
      this.#turn();
    }
  }

  /** What the loop has for this socket next: one callback of libuv's. */
  #event(): (() => void) | undefined {
    if (this.destroyed) return;
    if (this.#wants && !this._readableState.ended) {
      if (this.#unread.length > 0) return () => this.#take();
      if (this.#peerEnded)
        return () => {
          if (this.#reset) this.destroy(systemError('read', 'ECONNRESET'));
          else peerEOF(this);
        };
    }
    if (this.#peerGone && this.#blocked)
      return () => this.#blocked?.(systemError('write', 'EPIPE'));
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
    handleCompletion(this.#next);
  }
  #next = (): void => {
    this.#due = false;
    this.#turn();
  };

  #take(): void {
    const bytes = this.#unread.shift() as Uint8Array;
    this.bytesRead += bytes.length;
    this.#activity();
    this.#post({ read: bytes.length });
    this.#wants = this.push(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length));
  }

  override _read(): void {
    this.#wants = true;
    if (!this.connecting) this.#later();
  }

  /** Runs `run` once connected; `cb` hears of a socket closed before. */
  #connected(run: () => void, cb: (error?: Error) => void): void {
    if (!this.connecting) {
      run();
      return;
    }
    const onConnect = (): void => {
      this.off('close', onClose);
      run();
    };
    const onClose = (): void => {
      this.off('connect', onConnect);
      cb(socketClosedBeforeConnectionError());
    };
    this.once('connect', onConnect);
    this.once('close', onClose);
  }

  override _write(chunk: Uint8Array, _encoding: string, cb: (error?: Error) => void): void {
    this.#connected(() => this.#send(chunk, cb), cb);
  }

  #send(bytes: Uint8Array, cb: (error?: Error) => void, from = 0): void {
    if (this.#peerGone) {
      cb(systemError('write', 'EPIPE'));
      return;
    }
    let sent = from;
    while (this.#room > 0 && sent < bytes.length) {
      const part = Math.min(this.#room, bytes.length - sent, READ);
      this.#room -= part;
      // A clone carries the whole buffer under a view.
      this.#post({ data: unpooledCopy(bytes.subarray(sent, sent + part)) });
      sent += part;
    }
    this.#activity();
    if (sent === bytes.length) {
      this.#written += sent;
      cb();
      return;
    }
    // In the writer's async context, whoever makes the room.
    this.#blocked = bindFrame((error?: Error) => {
      this.#blocked = undefined;
      if (error) cb(error);
      else this.#send(bytes, cb, sent);
    });
  }

  override _final(cb: (error?: Error) => void): void {
    this.#connected(() => {
      this.#post({ end: true });
      handleCompletion(cb);
    }, cb);
  }

  #leave(): void {
    this.#post({ gone: true });
    this.#channel?.close();
    this.#channel = undefined;
  }

  _destroy(err: Error | null, cb: (error: Error | null) => void): void {
    this.connecting = false;
    clearTimeout(this.#timer);
    open.delete(this);
    this.#over.abort();
    this.#release?.();
    this.#unread.length = 0;
    if (!this.#answered) this.#leave();
    cb(err);
    this.#closed?.();
    if (this.#programOver) return;
    const closed = (): void => responseTick(() => this.emit('close', !!err));
    const over = (): void => {
      if (!this.#blocked) {
        closed();
        return;
      }
      this.#blocked(systemError('write', 'ECANCELED'));
      handleCompletion(closed);
    };
    runInFrame(this.#frame, handleCompletion, undefined, [over]);
  }

  get pending(): boolean {
    return this.connecting || this.#channel === undefined;
  }

  get readyState(): string {
    if (this.connecting) return 'opening';
    if (this.readable && this.writable) return 'open';
    if (this.readable) return 'readOnly';
    return this.writable ? 'writeOnly' : 'closed';
  }

  get bytesWritten(): number {
    return this.#written + this.writableLength;
  }

  setTimeout(msecs: unknown, callback?: () => void): this {
    this.timeout = timerDuration(msecs, 'msecs');
    clearTimeout(this.#timer);
    this.#timer = undefined;
    if (this.timeout !== 0 && !this.destroyed) {
      this.#timer = setTimeout(() => this.emit('timeout'), this.timeout);
      this.#timer.unref?.();
    }
    if (callback) {
      if (this.timeout === 0) this.removeListener('timeout', callback);
      else this.once('timeout', callback);
    }
    return this;
  }

  /** As Node: the timer keeps the async context of `setTimeout()`, whoever moves the bytes. */
  #activity(): void {
    this.#timer?.refresh?.(); // a fake of the program may have none
  }

  /** As in Node, TCP's options do nothing to a pipe. */
  setNoDelay(_noDelay?: unknown): this {
    return this;
  }

  setKeepAlive(_enable?: unknown, _initialDelay?: unknown): this {
    return this;
  }

  ref(): this {
    this.#ref = true;
    return this;
  }

  unref(): this {
    this.#ref = false;
    return this;
  }

  address(): object {
    return {};
  }

  /** The program ended: nothing is left to tell. */
  static closeAll(): void {
    for (const socket of open) {
      socket.#programOver = true;
      socket.destroy();
    }
  }

  destroySoon(): void {
    if (this.writable) this.end();
    if (this.writableFinished) this.destroy();
    else this.once('finish', () => this.destroy());
  }
}

let opened = 0;

export function connectPath(
  path: string,
  options: PathSocketOptions & {
    readonly signal?: AbortSignal;
    readonly timeout?: unknown;
    readonly onread?: { readonly callback?: unknown } | null;
  },
): PathSocket {
  const names = files('net.connect.path');
  const valid = checkPath('net.connect.path', path);
  if (typeof options.onread?.callback === 'function')
    throw new NotImplementedError('net.connect.onread', "read the socket's 'data'");
  const socket = new PathSocket(`rifty:socket:${REALM}.${++opened}`, options);
  if (options.timeout) socket.setTimeout(options.timeout);
  if (options.signal) addAbortSignal(options.signal, socket);
  if (socket.destroyed) return socket;
  let id: string | undefined;
  let code = valid ? 'ECONNREFUSED' : 'EINVAL';
  try {
    if (valid) id = names.at(path);
  } catch (error) {
    code = (error as { code: string }).code;
  }
  if (id === undefined) {
    const error = systemError('connect', code, path);
    loopTask(bindFrame(() => void socket.destroy(error)));
  } else socket.connect(id, path);
  return socket;
}

interface Listener {
  readonly onConnection: (connection: string, realm: string) => void;
  readonly release: () => void;
}

/** This realm's bound sockets. */
const listeners = new Map<string, Listener>();
let bound = 0;
let knocks: BroadcastChannel | undefined;

function answerKnocks(): void {
  if (knocks) return;
  // Stays for the realm's life: a closed server's entry may still be found under another name.
  knocks = openHostBroadcastChannel(knocksName(REALM));
  const answer = ({ to, connection, realm }: Knock): void => {
    const listener = listeners.get(to);
    if (listener) {
      listener.onConnection(connection, realm);
      return;
    }
    const channel = openHostBroadcastChannel(connection);
    channel.postMessage({ refuse: true } satisfies Frame);
    channel.close();
  };
  // Held first: the peer waits for this realm's lock from its answer on.
  knocks.onmessage = ({ data }: MessageEvent<Knock>) =>
    void holdRealm().then(() => deferTask(() => answer(data)));
}

/** Binds `path`; the returned call closes it. Throws Node's listen error. */
export function listenPath(
  path: string,
  access: { readable: boolean; writable: boolean },
  onConnection: Listener['onConnection'],
  holding: () => boolean,
): () => void {
  const names = files('net.Server.listen.path');
  if (!checkPath('net.Server.listen.path', path)) throw listenError('EINVAL', path);
  const id = `${REALM}.${++bound}`;
  // Who finds the entry waits for this lock; a host has it by now (`realmHeld`).
  void holdRealm();
  answerKnocks();
  let entry: string;
  try {
    entry = names.bind(path, id, access);
  } catch (error) {
    const { code } = error as { code: string };
    // libuv's: a missing directory is no permission.
    throw listenError(code === 'EEXIST' ? 'EADDRINUSE' : code === 'ENOENT' ? 'EACCES' : code, path);
  }
  const release = holdLoop(holding, 'PipeServerWrap');
  listeners.set(id, { onConnection, release });
  return () => {
    release();
    listeners.delete(id);
    names.unlink(entry);
  };
}

/** The program ended: its descriptors close, its peers hear it. */
function closePaths(): void {
  for (const { release } of listeners.values()) release();
  listeners.clear();
  PathSocket.closeAll();
}
