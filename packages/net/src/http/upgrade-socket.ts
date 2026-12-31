import { Buffer, Duplex, NotImplementedError, deferTask, unpooledConcat } from '@riftydev/io';
import { unpooledCopy } from '@riftydev/io';
import { bindFrame, clearTimeout, setTimeout } from '@riftydev/io/internal';
import type { SocketHold } from '@riftydev/io/internal';
import type { WsMessage } from '../ws/in-process.ts';
import { parseError } from './client-headers.ts';
import { handleCompletion, peerEOF, responseTick } from './client-socket.ts';
import { sha1 } from './sha1.ts';

export interface WebSocketBridgeFrame {
  /**
   * `reply`: the server's bytes where a browser would refuse the handshake; `plain`: nobody hears
   * `'upgrade'` there, the request is one like any other.
   */
  type: 'host' | 'open' | 'probe' | 'accept' | 'open-ack' | 'reply' | 'plain' | 'msg' | 'close';
  cid: string;
  /** On `open-ack` and `reply` a string is the whole head of a 101. */
  data?: WsMessage;
  opcode?: number;
  code?: number;
  reason?: string;
  from?: 'client' | 'server';
  url?: string;
  /** On `open` of a page: it says `wss:`, and not after its site. */
  tls?: boolean;
  /** The path as the client wrote it; a page's client has only its URL. */
  target?: string;
  /** On `open`; none: `GET`, a browser's. */
  method?: string;
  /** On `open`, as `rawHeaders`: all a program sends; of a page, what the rest does not say. */
  headers?: readonly string[];
  /** On `open` and `probe`: no host's page has to pass it on, or one did. A preview page's has none. */
  passed?: boolean;
  protocols?: readonly string[];
  protocol?: string;
  /** `open`, `accept` (the port's owner has the upgrade): the sender's realm (`realm-life.ts`). */
  realm?: string;
}
export interface WebSocketUpgradeSocketOptions extends WebSocketClientSocketOptions {
  readonly url: string;
  readonly protocols: readonly string[];
  readonly encrypted?: boolean;
  /** `Sec-WebSocket-Key`; the answer's accept value is checked against it. */
  readonly key?: string;
}

export interface WebSocketClientSocketOptions {
  readonly cid: string;
  /** What holds its process (`LoopHandle`; outside, the host socket's own). */
  readonly handle?: SocketHold;
  readonly maxPayload?: number;
  readonly sendBridgeFrame: (frame: WebSocketBridgeFrame) => void;
  /** The client's FIN before any Close: what its connection has of one (the host's `WebSocket` closes). */
  readonly shutdown?: () => void;
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_PAYLOAD = 100 * 1024 * 1024;
const MESSAGE_TOO_BIG_REASON = 'websocket message too big';
const SWITCHING = 'HTTP/1.1 101';
const textEncoder = new TextEncoder();

type ParsedFrame =
  | { kind: 'frame'; fin: boolean; opcode: number; payload: Buffer; byteLength: number }
  | { kind: 'need-more' }
  | { kind: 'protocol-error'; reason: string; code?: number };

type FragmentedMessage = {
  opcode: 0x1 | 0x2;
  chunks: Buffer[];
  size: number;
};

/** What both sides share. A program puts its own fields on the socket: the rest is `#private`. */
interface Bridge {
  readonly cid: string;
  readonly send: (frame: WebSocketBridgeFrame) => void;
  readonly maxPayload: number;
  readonly handle: SocketHold | undefined;
  readonly shutdown: (() => void) | undefined;
  closeSent: boolean;
  fragments: FragmentedMessage | null;
}

abstract class UpgradeSocket extends Duplex {
  readonly remoteAddress = '127.0.0.1';
  readonly localAddress = '127.0.0.1';
  readonly remotePort = 0;
  readonly localPort = 0;
  readonly #bridge: Bridge;
  #closeFrameReceived = false;
  #timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  readonly #closed = bindFrame((failed: boolean) => this.emit('close', failed));

  readonly #side: 'client' | 'server';

  constructor(opts: WebSocketClientSocketOptions, side: 'client' | 'server') {
    const options = { allowHalfOpen: side === 'server', emitClose: false };
    super(options);
    // Prime the readable side. A flowing ws receiver needs synchronous push.
    this.read(0);
    this.#side = side;
    const { cid, handle, sendBridgeFrame: send, shutdown } = opts;
    const maxPayload = normaliseMaxPayload(opts.maxPayload);
    this.#bridge = { cid, send, maxPayload, handle, shutdown, closeSent: false, fragments: null };
  }

  setTimeout(timeout: number, cb?: () => void): this {
    if (cb) this.once('timeout', cb);
    if (this.#timeoutTimer) clearTimeout(this.#timeoutTimer);
    this.#timeoutTimer = timeout > 0 ? setTimeout(() => this.emit('timeout'), timeout) : null;
    (this.#timeoutTimer as { unref?(): void } | null)?.unref?.();
    return this;
  }

  setNoDelay(_noDelay = true): this {
    return this;
  }

  setKeepAlive(_enable = false, _initialDelay?: number): this {
    return this;
  }

  ref(): this {
    this.#bridge.handle?.ref();
    return this;
  }

  unref(): this {
    this.#bridge.handle?.unref();
    return this;
  }

  override _read(): void {}

  override _final(cb: () => void): void {
    handleCompletion(() => {
      cb();
      handleCompletion(() => {
        if (this.destroyed || this._readableState.ended) return;
        if (this.#closeFrameReceived) peerEOF(this);
        else if (this.#side === 'server') this.destroy();
        else if (!this.#bridge.closeSent) this.#bridge.shutdown?.();
      });
    });
  }

  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    if (this.#timeoutTimer) clearTimeout(this.#timeoutTimer);
    // A ws client can time out after sending Close to a silent server.
    const waiting =
      this.#side === 'client' && !this.#closeFrameReceived && !this._readableState.ended;
    if (!this.#bridge.closeSent || (waiting && !err))
      this.#postClose(1006, err?.message ?? 'socket destroyed');
    this.#bridge.fragments = null;
    // Not at 'close': the program may have dropped every listener.
    this.#bridge.handle?.end();
    cb(err);
    responseTick(() => deferTask(() => this.#closed(!!err)));
  }

  // The bridge's side of a socket is not on the object the program gets.
  static bridge(socket: UpgradeSocket): Bridge {
    return socket.#bridge;
  }

  static receive(socket: UpgradeSocket, data: WsMessage, opcode?: number): void {
    if (socket.destroyed || socket.#closeFrameReceived || socket._readableState.ended) return;
    if (opcode === 0x8) socket.#closeFrameReceived = true;
    const encode = socket.#side === 'server' ? encodeClientFrame : encodeServerFrame;
    socket.push(encode(opcode ?? (typeof data === 'string' ? 0x1 : 0x2), normalisePayload(data)));
  }

  static receiveClose(socket: UpgradeSocket, code = 1000, reason = ''): void {
    // The peer is gone: what the program has not read yet, EOF included, holds no process.
    if (code === 1006) socket.#bridge.handle?.end();
    if (socket.destroyed || socket._readableState.ended) return;
    if (code === 1006) {
      socket.#bridge.closeSent = true;
      peerEOF(socket);
    } else if (!socket.#closeFrameReceived) {
      UpgradeSocket.receive(socket, closeFrameBody(code, reason), 0x8);
      if (socket.writableFinished) peerEOF(socket);
      else if (socket.#bridge.closeSent) socket.#finishClose();
    }
  }

  static sendClose(socket: UpgradeSocket, code: number, reason: string): void {
    if (socket.#bridge.closeSent) return;
    socket.#bridge.closeSent = true;
    socket.#postClose(code, reason);
    if (socket.#closeFrameReceived) socket.#finishClose();
  }

  static fail(socket: UpgradeSocket, reason: string, code = 1002): void {
    UpgradeSocket.sendClose(socket, code, reason);
    socket.destroy(new Error(reason));
  }

  #postClose(code: number, reason: string): void {
    this.#bridge.send({ type: 'close', cid: this.#bridge.cid, code, reason, from: this.#side });
  }

  // A peer Close is data. Allow its receiver to reply, even asynchronously.
  #finishClose(): void {
    deferTask(() => {
      if (this.writable) this.end();
    });
  }

  destroySoon(): void {
    this.destroy();
  }

  address(): { address: string; family: 'IPv4'; port: number } {
    return { address: this.localAddress, family: 'IPv4', port: this.localPort };
  }
}

export class WebSocketUpgradeSocket extends UpgradeSocket {
  readonly encrypted: boolean;
  readonly #protocols: readonly string[];
  readonly #key: string | undefined;
  #handshakeBuffer = Buffer.alloc(0);
  #serverFrameBuffer = Buffer.alloc(0);
  #handshakeState: 'pending' | 'accepted' | 'refused' = 'pending';

  constructor(opts: WebSocketUpgradeSocketOptions) {
    super(opts, 'server');
    this.#protocols = opts.protocols;
    this.#key = opts.key;
    this.encrypted = opts.encrypted ?? false;
  }

  get #bridge(): Bridge {
    return UpgradeSocket.bridge(this);
  }

  override _write(bytes: Buffer, _encoding: string, cb: () => void): void {
    if (this.#handshakeState === 'pending') this.#consumeHandshakeBytes(bytes);
    else if (this.#handshakeState === 'accepted') this.#consumeServerFrameBytes(bytes);
    else this.#reply(unpooledCopy(bytes));
    cb();
  }

  /** The client judges a 101, as in Node; `open-ack` tells a browser that it would take this one. */
  #consumeHandshakeBytes(bytes: Buffer): void {
    this.#handshakeBuffer = unpooledConcat([this.#handshakeBuffer, bytes]);
    const buffer = this.#handshakeBuffer;
    if (!SWITCHING.startsWith(buffer.toString('latin1', 0, SWITCHING.length))) {
      this.#handshakeState = 'refused';
      this.#reply(buffer);
      return;
    }
    const sep = indexOfHeaderEnd(buffer);
    if (sep === -1) return;
    const data = buffer.toString('latin1', 0, sep);
    const { raw } = parseResponseHead(data);
    const protocol = headerOf(raw, 'sec-websocket-protocol') ?? '';
    const valid =
      headerOf(raw, 'upgrade')?.toLowerCase() === 'websocket' &&
      connectionHasUpgrade(headerOf(raw, 'connection')) &&
      (!this.#key || headerOf(raw, 'sec-websocket-accept') === acceptKey(this.#key)) &&
      (protocol === '' || this.#protocols.includes(protocol));
    this.#handshakeState = 'accepted';
    const { cid, send } = this.#bridge;
    send({ type: valid ? 'open-ack' : 'reply', cid, protocol, data });
    const tail = unpooledCopy(buffer.subarray(sep + 4));
    this.#handshakeBuffer = Buffer.alloc(0);
    if (tail.byteLength > 0) this.#consumeServerFrameBytes(tail);
  }

  #reply(data: Buffer): void {
    this.#bridge.send({ type: 'reply', cid: this.#bridge.cid, data });
  }

  #consumeServerFrameBytes(bytes: Buffer): void {
    this.#serverFrameBuffer = unpooledConcat([this.#serverFrameBuffer, bytes]);
    for (;;) {
      const parsed = parseFrame(this.#serverFrameBuffer, {
        mask: 'forbidden',
        maxPayload: this.#bridge.maxPayload,
      });
      if (parsed.kind === 'need-more') return;
      if (parsed.kind === 'protocol-error') {
        UpgradeSocket.fail(this, parsed.reason, parsed.code ?? 1002);
        return;
      }
      this.#serverFrameBuffer = unpooledCopy(this.#serverFrameBuffer.subarray(parsed.byteLength));
      this.#handleServerFrame(parsed.fin, parsed.opcode, parsed.payload);
    }
  }

  #handleServerFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x0) {
      this.#handleServerContinuation(fin, payload);
      return;
    }
    if (opcode === 0x1) {
      this.#handleServerDataFrame(fin, 0x1, payload);
      return;
    }
    if (opcode === 0x2) {
      this.#handleServerDataFrame(fin, 0x2, payload);
      return;
    }
    if (opcode === 0x8) {
      const close = parseClosePayload(payload);
      if (close.kind === 'protocol-error') {
        UpgradeSocket.fail(this, close.reason, close.code);
        return;
      }
      const { code, reason } = close;
      UpgradeSocket.sendClose(this, code, reason);
      // Synthetic peer reply for a server-initiated Close (net/ws-bridge-close). No peer answers
      // inside write(): ws marks itself closing, and arms its close timer, only after it.
      deferTask(() => UpgradeSocket.receiveClose(this, code, reason));
      return;
    }
    if (opcode === 0x9 || opcode === 0xa) {
      // Relay once. The real ws peer answers ping itself.
      this.#bridge.send({ type: 'msg', cid: this.#bridge.cid, data: payload, opcode });
      return;
    }
    UpgradeSocket.sendClose(this, 1002, `unsupported websocket opcode ${opcode}`);
    this.destroy();
  }

  #handleServerDataFrame(fin: boolean, opcode: 0x1 | 0x2, payload: Buffer): void {
    if (this.#bridge.fragments !== null) {
      UpgradeSocket.fail(this, 'new websocket data frame before fragmented message completed');
      return;
    }
    if (payload.byteLength > this.#bridge.maxPayload) {
      UpgradeSocket.fail(this, MESSAGE_TOO_BIG_REASON, 1009);
      return;
    }
    if (!fin) {
      this.#bridge.fragments = { opcode, chunks: [payload], size: payload.byteLength };
      return;
    }
    this.#sendServerMessage(opcode, payload);
  }

  #handleServerContinuation(fin: boolean, payload: Buffer): void {
    if (this.#bridge.fragments === null) {
      UpgradeSocket.fail(this, 'unexpected websocket continuation frame');
      return;
    }
    const nextSize = this.#bridge.fragments.size + payload.byteLength;
    if (nextSize > this.#bridge.maxPayload) {
      this.#bridge.fragments = null;
      UpgradeSocket.fail(this, MESSAGE_TOO_BIG_REASON, 1009);
      return;
    }
    this.#bridge.fragments.chunks.push(payload);
    this.#bridge.fragments.size = nextSize;
    if (!fin) return;
    const message = this.#bridge.fragments;
    this.#bridge.fragments = null;
    this.#sendServerMessage(message.opcode, unpooledConcat(message.chunks));
  }

  #sendServerMessage(opcode: 0x1 | 0x2, payload: Buffer): void {
    if (opcode === 0x1) {
      let text: string;
      try {
        text = decodeFatalUtf8(payload);
      } catch {
        UpgradeSocket.fail(this, 'invalid utf-8 websocket text frame', 1007);
        return;
      }
      this.#bridge.send({ type: 'msg', cid: this.#bridge.cid, data: text });
      return;
    }
    this.#bridge.send({ type: 'msg', cid: this.#bridge.cid, data: payload });
  }
}

export class WebSocketClientSocket extends UpgradeSocket {
  readonly encrypted = false;
  #clientFrameBuffer = Buffer.alloc(0);

  constructor(opts: WebSocketClientSocketOptions) {
    super(opts, 'client');
    Object.assign(this._readableState, { dataEmitted: true }); // Upgrade head already read.
  }

  get #bridge(): Bridge {
    return UpgradeSocket.bridge(this);
  }

  override _write(bytes: Buffer, _encoding: string, cb: () => void): void {
    this.#consumeClientFrameBytes(bytes);
    cb();
  }

  #consumeClientFrameBytes(bytes: Buffer): void {
    this.#clientFrameBuffer = unpooledConcat([this.#clientFrameBuffer, bytes]);
    for (;;) {
      const parsed = parseFrame(this.#clientFrameBuffer, {
        mask: 'required',
        maxPayload: this.#bridge.maxPayload,
      });
      if (parsed.kind === 'need-more') return;
      if (parsed.kind === 'protocol-error') {
        UpgradeSocket.fail(this, parsed.reason, parsed.code ?? 1002);
        return;
      }
      this.#clientFrameBuffer = unpooledCopy(this.#clientFrameBuffer.subarray(parsed.byteLength));
      this.#handleClientFrame(parsed.fin, parsed.opcode, parsed.payload);
    }
  }

  #handleClientFrame(fin: boolean, opcode: number, payload: Buffer): void {
    if (opcode === 0x0) {
      this.#handleClientContinuation(fin, payload);
      return;
    }
    if (opcode === 0x1) {
      this.#handleClientDataFrame(fin, 0x1, payload);
      return;
    }
    if (opcode === 0x2) {
      this.#handleClientDataFrame(fin, 0x2, payload);
      return;
    }
    if (opcode === 0x8) {
      const close = parseClosePayload(payload);
      if (close.kind === 'protocol-error') {
        UpgradeSocket.fail(this, close.reason, close.code);
        return;
      }
      UpgradeSocket.sendClose(this, close.code, close.reason);
      return;
    }
    if (opcode === 0x9 || opcode === 0xa) {
      this.#bridge.send({ type: 'msg', cid: this.#bridge.cid, data: payload, opcode });
      return;
    }
    UpgradeSocket.fail(this, `unsupported websocket opcode ${opcode}`, 1002);
  }

  #handleClientDataFrame(fin: boolean, opcode: 0x1 | 0x2, payload: Buffer): void {
    if (this.#bridge.fragments !== null) {
      this.destroy(new Error('new websocket data frame before fragmented message completed'));
      return;
    }
    if (payload.byteLength > this.#bridge.maxPayload) {
      UpgradeSocket.fail(this, MESSAGE_TOO_BIG_REASON, 1009);
      return;
    }
    if (!fin) {
      this.#bridge.fragments = { opcode, chunks: [payload], size: payload.byteLength };
      return;
    }
    this.#sendClientMessage(opcode, payload);
  }

  #handleClientContinuation(fin: boolean, payload: Buffer): void {
    if (this.#bridge.fragments === null) {
      this.destroy(new Error('unexpected websocket continuation frame'));
      return;
    }
    const nextSize = this.#bridge.fragments.size + payload.byteLength;
    if (nextSize > this.#bridge.maxPayload) {
      this.#bridge.fragments = null;
      UpgradeSocket.fail(this, MESSAGE_TOO_BIG_REASON, 1009);
      return;
    }
    this.#bridge.fragments.chunks.push(payload);
    this.#bridge.fragments.size = nextSize;
    if (!fin) return;
    const message = this.#bridge.fragments;
    this.#bridge.fragments = null;
    this.#sendClientMessage(message.opcode, unpooledConcat(message.chunks));
  }

  #sendClientMessage(opcode: 0x1 | 0x2, payload: Buffer): void {
    if (opcode === 0x1) {
      let text: string;
      try {
        text = decodeFatalUtf8(payload);
      } catch {
        UpgradeSocket.fail(this, 'invalid utf-8 websocket text frame', 1007);
        return;
      }
      this.#bridge.send({ type: 'msg', cid: this.#bridge.cid, data: text });
      return;
    }
    this.#bridge.send({ type: 'msg', cid: this.#bridge.cid, data: payload });
  }
}

/** The request of a browser's `WebSocket`; `own` is what its page told of itself. */
export function createWebSocketUpgradeHeaders(opts: {
  readonly host: string;
  readonly own: readonly string[];
  readonly key: string;
  readonly protocols: readonly string[];
}): readonly string[] {
  return [
    ...['Host', opts.host, 'Connection', 'Upgrade', 'Upgrade', 'websocket', ...opts.own],
    ...['Sec-WebSocket-Version', '13', 'Sec-WebSocket-Key', opts.key],
    ...(opts.protocols.length > 0 ? ['Sec-WebSocket-Protocol', opts.protocols.join(', ')] : []),
  ];
}

export function createWebSocketKey(): string {
  const bytes = new Uint8Array(16);
  fillRandom(bytes);
  return unpooledCopy(bytes).toString('base64');
}

/** Of a server that names only the protocol: rifty's own `WebSocketServer`, one outside. */
export function switchingHead(key: string, protocol: string | undefined): string {
  const head = `${SWITCHING} Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${acceptKey(key)}`;
  return protocol ? `${head}\r\nSec-WebSocket-Protocol: ${protocol}` : head;
}

function acceptKey(key: string): string {
  return sha1Base64(`${key}${WS_GUID}`);
}

function sha1Base64(input: string): string {
  return unpooledCopy(sha1(textEncoder.encode(input))).toString('base64');
}

function indexOfHeaderEnd(buf: Buffer): number {
  for (let i = 0; i <= buf.byteLength - 4; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}

/** Without its empty line; `raw` as `rawHeaders`. */
export function parseResponseHead(head: string): { statusMessage: string; raw: string[] } {
  const [status = '', ...lines] = head.split('\r\n');
  const raw: string[] = [];
  for (const line of lines) {
    const colon = line.indexOf(':');
    if (colon > 0) raw.push(line.slice(0, colon), headerValueOf(line.slice(colon + 1)));
  }
  return { statusMessage: status.slice(SWITCHING.length + 1), raw };
}

/** As a parser gives it. */
export function headerValueOf(sent: string): string {
  return sent.replace(/^[ \t]+|[ \t]+$/g, '');
}

export function headerOf(raw: readonly string[], name: string): string | undefined {
  const at = raw.findIndex((item, i) => i % 2 === 0 && item.toLowerCase() === name);
  return at === -1 ? undefined : raw[at + 1];
}

/** Node's parser counts so: the target or the reason, names and values. */
export function headerOverflow(first: string, raw: readonly string[], limit: number): boolean {
  return first.length + raw.join('').length >= limit;
}

export function headerOverflowError(): Error {
  return parseError('Header overflow', 'HPE_HEADER_OVERFLOW');
}

function connectionHasUpgrade(value: string | undefined): boolean {
  return value
    ? value
        .split(',')
        .map((token) => token.trim().toLowerCase())
        .includes('upgrade')
    : false;
}

function parseFrame(
  buf: Buffer,
  opts: { readonly mask: 'forbidden' | 'required'; readonly maxPayload: number },
): ParsedFrame {
  if (buf.byteLength < 2) return { kind: 'need-more' };
  const b0 = buf[0]!;
  const b1 = buf[1]!;
  const fin = (b0 & 0x80) !== 0;
  const rsv = b0 & 0x70;
  const opcode = b0 & 0x0f;
  const masked = (b1 & 0x80) !== 0;
  let len = b1 & 0x7f;
  let off = 2;
  const isControlFrame = opcode >= 0x8;
  if (rsv !== 0)
    return { kind: 'protocol-error', reason: 'websocket extensions are not negotiated' };
  if (opts.mask === 'forbidden' && masked) {
    return { kind: 'protocol-error', reason: 'masked websocket frame from server' };
  }
  if (opts.mask === 'required' && !masked) {
    return { kind: 'protocol-error', reason: 'unmasked websocket frame from client' };
  }
  if (isControlFrame && !fin) {
    return { kind: 'protocol-error', reason: 'websocket control frame fragmented' };
  }
  if (isControlFrame && len > 125) {
    return { kind: 'protocol-error', reason: 'websocket control frame too large' };
  }
  if (len === 126) {
    if (buf.byteLength < off + 2) return { kind: 'need-more' };
    len = (buf[off]! << 8) | buf[off + 1]!;
    if (isControlFrame) {
      return { kind: 'protocol-error', reason: 'websocket control frame too large' };
    }
    off += 2;
  } else if (len === 127) {
    if (buf.byteLength < off + 8) return { kind: 'need-more' };
    const high =
      (buf[off]! * 2 ** 24 + (buf[off + 1]! << 16) + (buf[off + 2]! << 8) + buf[off + 3]!) *
      2 ** 32;
    const low =
      buf[off + 4]! * 2 ** 24 + (buf[off + 5]! << 16) + (buf[off + 6]! << 8) + buf[off + 7]!;
    const total = high + low;
    if (!Number.isSafeInteger(total)) {
      return { kind: 'protocol-error', reason: 'websocket frame too large' };
    }
    len = total;
    if (isControlFrame) {
      return { kind: 'protocol-error', reason: 'websocket control frame too large' };
    }
    off += 8;
  }
  if (len > opts.maxPayload) {
    return { kind: 'protocol-error', code: 1009, reason: MESSAGE_TOO_BIG_REASON };
  }
  const maskOff = off;
  if (masked) off += 4;
  if (buf.byteLength < off + len) return { kind: 'need-more' };
  const payload = unpooledCopy(buf.subarray(off, off + len));
  if (masked) {
    for (let i = 0; i < payload.byteLength; i++) payload[i] = payload[i]! ^ buf[maskOff + (i % 4)]!;
  }
  return { kind: 'frame', fin, opcode, payload, byteLength: off + len };
}

function encodeClientFrame(opcode: number, payload: Uint8Array): Buffer {
  return encodeFrame(opcode, payload, true);
}

function encodeServerFrame(opcode: number, payload: Uint8Array): Buffer {
  return encodeFrame(opcode, payload, false);
}

function encodeFrame(opcode: number, payload: Uint8Array, masked: boolean): Buffer {
  const len = payload.byteLength;
  const lenBytes = len < 126 ? 0 : len <= 0xffff ? 2 : 8;
  const maskBytes = masked ? 4 : 0;
  const headerLen = 2 + lenBytes + maskBytes;
  const out = Buffer.alloc(headerLen + len);
  out[0] = 0x80 | opcode;
  if (len < 126) {
    out[1] = (masked ? 0x80 : 0) | len;
  } else if (len <= 0xffff) {
    out[1] = (masked ? 0x80 : 0) | 126;
    out[2] = (len >>> 8) & 0xff;
    out[3] = len & 0xff;
  } else {
    out[1] = (masked ? 0x80 : 0) | 127;
    const high = Math.floor(len / 2 ** 32);
    const low = len >>> 0;
    out[2] = (high >>> 24) & 0xff;
    out[3] = (high >>> 16) & 0xff;
    out[4] = (high >>> 8) & 0xff;
    out[5] = high & 0xff;
    out[6] = (low >>> 24) & 0xff;
    out[7] = (low >>> 16) & 0xff;
    out[8] = (low >>> 8) & 0xff;
    out[9] = low & 0xff;
  }
  let payloadOffset = 2 + lenBytes;
  if (masked) {
    const mask = new Uint8Array(4);
    fillRandom(mask);
    out.set(mask, payloadOffset);
    payloadOffset += 4;
    for (let i = 0; i < len; i++) out[payloadOffset + i] = payload[i]! ^ mask[i % 4]!;
  } else {
    out.set(payload, payloadOffset);
  }
  return out;
}

function fillRandom(bytes: Uint8Array): void {
  const webCrypto = globalThis.crypto;
  if (!webCrypto?.getRandomValues) {
    throw new NotImplementedError(
      'net.websocket.client-mask-randomness',
      'masking client WebSocket frames needs WebCrypto getRandomValues, absent in this realm',
    );
  }
  webCrypto.getRandomValues(bytes);
}

function normaliseMaxPayload(value: number | undefined): number {
  if (value === undefined) return DEFAULT_MAX_PAYLOAD;
  // ws semantics: maxPayload 0 disables the cap. `len > Infinity` is always false.
  if (value === 0) return Number.POSITIVE_INFINITY;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError('websocket maxPayload must be a non-negative safe integer');
  }
  return value;
}

function decodeFatalUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

function normalisePayload(data: WsMessage): Uint8Array {
  if (typeof data === 'string') return textEncoder.encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

function closePayload(code: number, reason: string): Buffer {
  const reasonBytes = textEncoder.encode(reason);
  const payload = Buffer.alloc(2 + reasonBytes.byteLength);
  payload[0] = (code >>> 8) & 0xff;
  payload[1] = code & 0xff;
  payload.set(reasonBytes, 2);
  return payload;
}

function closeFrameBody(code: number, reason: string): Buffer {
  // Reserved browser CloseEvent codes require a bodyless Close (RFC 6455 §7.4.1).
  return isValidReceivedCloseCode(code) ? closePayload(code, reason) : Buffer.alloc(0);
}

function parseClosePayload(
  payload: Buffer,
):
  | { kind: 'ok'; code: number; reason: string }
  | { kind: 'protocol-error'; code: number; reason: string } {
  if (payload.byteLength === 0) return { kind: 'ok', code: 1005, reason: '' };
  if (payload.byteLength === 1) {
    return { kind: 'protocol-error', code: 1002, reason: 'invalid websocket close payload' };
  }
  const code = (payload[0]! << 8) | payload[1]!;
  if (!isValidReceivedCloseCode(code)) {
    return { kind: 'protocol-error', code: 1002, reason: 'invalid websocket close code' };
  }
  try {
    return { kind: 'ok', code, reason: decodeFatalUtf8(payload.subarray(2)) };
  } catch {
    return { kind: 'protocol-error', code: 1007, reason: 'invalid utf-8 websocket close reason' };
  }
}

function isValidReceivedCloseCode(code: number): boolean {
  if (code >= 3000 && code <= 4999) return true;
  if (code < 1000 || code >= 1016) return false;
  return code !== 1004 && code !== 1005 && code !== 1006 && code !== 1015;
}
