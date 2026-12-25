import { Buffer, Duplex, NotImplementedError, deferTask, unpooledConcat } from '@riftydev/io';
import { unpooledCopy } from '@riftydev/io';
import { bindFrame } from '@riftydev/io/internal';
import type { WsMessage } from '../ws/in-process.ts';
import { handleCompletion, peerEOF, responseTick } from './client-socket.ts';

export interface WebSocketBridgeFrame {
  type: 'open' | 'probe' | 'accept' | 'open-ack' | 'msg' | 'close';
  cid: string;
  data?: WsMessage;
  opcode?: number;
  code?: number;
  reason?: string;
  from?: 'client' | 'server';
  url?: string;
  origin?: string;
  key?: string;
  protocols?: readonly string[];
  protocol?: string;
  /** `open`, `accept` (the port's owner has the upgrade): the sender's realm (`realm-life.ts`). */
  realm?: string;
}
export interface WebSocketUpgradeSocketOptions {
  readonly cid: string;
  readonly url: string;
  readonly protocols: readonly string[];
  readonly encrypted?: boolean;
  /** `Sec-WebSocket-Key`; the answer's accept value is checked against it. */
  readonly key?: string;
  readonly maxPayload?: number;
  readonly sendBridgeFrame: (frame: WebSocketBridgeFrame) => void;
}

export interface WebSocketClientSocketOptions {
  readonly cid: string;
  readonly maxPayload?: number;
  readonly sendBridgeFrame: (frame: WebSocketBridgeFrame) => void;
  /** Holds the process until the returned call (`registry.ts` `holdLoop`), as a socket's handle does. */
  readonly hold?: () => () => void;
}

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_MAX_PAYLOAD = 100 * 1024 * 1024;
const MESSAGE_TOO_BIG_REASON = 'websocket message too big';
const NOT_AN_UPGRADE = 'invalid websocket upgrade response';
const UNKNOWN_PROTOCOL = 'server selected an unknown websocket protocol';
/** The server answered the upgrade, with something else than a WebSocket. */
export const HANDSHAKE_REFUSALS: ReadonlySet<string> = new Set([NOT_AN_UPGRADE, UNKNOWN_PROTOCOL]);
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
  #hold: (() => () => void) | undefined;
  #release: (() => void) | undefined;
  readonly #closed = bindFrame((failed: boolean) => this.emit('close', failed));

  readonly #side: 'client' | 'server';

  constructor(opts: WebSocketClientSocketOptions, side: 'client' | 'server') {
    const options = { allowHalfOpen: side === 'server', emitClose: false };
    super(options);
    // Prime the readable side. A flowing ws receiver needs synchronous push.
    this.read(0);
    this.#side = side;
    const { cid, sendBridgeFrame: send } = opts;
    const maxPayload = normaliseMaxPayload(opts.maxPayload);
    this.#bridge = { cid, send, maxPayload, closeSent: false, fragments: null };
    this.#hold = opts.hold;
    this.ref();
    // Node: a socket that has read EOF and writes nothing no longer holds the process.
    if (opts.hold) this.once('end', () => this.#letGo());
  }

  setTimeout(timeout: number, cb?: () => void): this {
    if (cb) this.once('timeout', cb);
    if (this.#timeoutTimer) clearTimeout(this.#timeoutTimer);
    this.#timeoutTimer = timeout > 0 ? setTimeout(() => this.emit('timeout'), timeout) : null;
    return this;
  }

  setNoDelay(_noDelay = true): this {
    return this;
  }

  setKeepAlive(_enable = false, _initialDelay?: number): this {
    return this;
  }

  ref(): this {
    this.#release ??= this.#hold?.();
    return this;
  }

  unref(): this {
    this.#release?.();
    this.#release = undefined;
    return this;
  }

  #letGo(): void {
    this.#release?.();
    this.#hold = this.#release = undefined;
  }

  override _read(): void {}

  override _final(cb: () => void): void {
    handleCompletion(() => {
      cb();
      handleCompletion(() => {
        if (this.destroyed || this._readableState.ended) return;
        if (this.#closeFrameReceived) peerEOF(this);
        else if (this.#side === 'server') this.destroy();
      });
    });
  }

  _destroy(err: Error | null, cb: (err: Error | null) => void): void {
    if (this.#timeoutTimer) clearTimeout(this.#timeoutTimer);
    this.#letGo();
    // A ws client can time out after sending Close to a silent server.
    const waiting =
      this.#side === 'client' && !this.#closeFrameReceived && !this._readableState.ended;
    if (!this.#bridge.closeSent || (waiting && !err))
      this.#postClose(1006, err?.message ?? 'socket destroyed');
    this.#bridge.fragments = null;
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
  #handshakeState: 'pending' | 'accepted' | 'failed' = 'pending';
  #selectedProtocol = '';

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
    cb();
  }

  #consumeHandshakeBytes(bytes: Buffer): void {
    this.#handshakeBuffer = unpooledConcat([this.#handshakeBuffer, bytes]);
    const sep = indexOfHeaderEnd(this.#handshakeBuffer);
    if (sep === -1) return;
    const head = unpooledCopy(this.#handshakeBuffer.subarray(0, sep + 4)).toString('latin1');
    const tail = unpooledCopy(this.#handshakeBuffer.subarray(sep + 4));
    this.#handshakeBuffer = Buffer.alloc(0);
    const response = parseHttpResponseHead(head);
    const expectedAccept = this.#key ? acceptKey(this.#key) : null;
    if (
      !response ||
      response.statusCode !== 101 ||
      response.headers.upgrade?.toLowerCase() !== 'websocket' ||
      !connectionHasUpgrade(response.headers.connection) ||
      (expectedAccept !== null && response.headers['sec-websocket-accept'] !== expectedAccept)
    ) {
      this.#failHandshake(NOT_AN_UPGRADE);
      return;
    }
    const protocol = response.headers['sec-websocket-protocol'] ?? '';
    if (protocol !== '' && !this.#protocols.includes(protocol)) {
      this.#failHandshake(UNKNOWN_PROTOCOL);
      return;
    }
    this.#selectedProtocol = protocol;
    this.#handshakeState = 'accepted';
    this.#bridge.send({
      type: 'open-ack',
      cid: this.#bridge.cid,
      protocol: this.#selectedProtocol,
    });
    if (tail.byteLength > 0) this.#consumeServerFrameBytes(tail);
  }

  #failHandshake(reason: string): void {
    this.#handshakeState = 'failed';
    UpgradeSocket.sendClose(this, 1006, reason);
    // The client leaves on a refusal; to the program that is a peer gone, not a socket error.
    deferTask(() => this.destroy());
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

export function createWebSocketUpgradeHeaders(opts: {
  readonly host: string;
  readonly origin?: string;
  readonly key: string;
  readonly protocols: readonly string[];
}): Record<string, string> {
  const headers: Record<string, string> = {
    host: opts.host,
    connection: 'Upgrade',
    upgrade: 'websocket',
    'sec-websocket-version': '13',
    'sec-websocket-key': opts.key,
  };
  if (opts.origin !== undefined) headers.origin = opts.origin;
  if (opts.protocols.length > 0) headers['sec-websocket-protocol'] = opts.protocols.join(', ');
  return headers;
}

export function createWebSocketKey(): string {
  const bytes = new Uint8Array(16);
  fillRandom(bytes);
  return unpooledCopy(bytes).toString('base64');
}

export function createWebSocketAccept(key: string): string {
  return acceptKey(key);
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

function parseHttpResponseHead(head: string): {
  statusCode: number;
  headers: Record<string, string>;
} | null {
  const lines = head.split('\r\n').filter((line) => line.length > 0);
  const status = /^HTTP\/1\.[01]\s+(\d{3})\b/.exec(lines[0] ?? '');
  if (!status) return null;
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return { statusCode: Number(status[1]), headers };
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

function sha1(bytes: Uint8Array): Uint8Array {
  const ml = bytes.length * 8;
  const withOne = bytes.length + 1;
  const paddedLen = Math.ceil((withOne + 8) / 64) * 64;
  const msg = new Uint8Array(paddedLen);
  msg.set(bytes);
  msg[bytes.length] = 0x80;
  const view = new DataView(msg.buffer);
  view.setUint32(paddedLen - 8, Math.floor(ml / 2 ** 32));
  view.setUint32(paddedLen - 4, ml >>> 0);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);

  for (let off = 0; off < msg.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) w[i] = rotl(w[i - 3]! ^ w[i - 8]! ^ w[i - 14]! ^ w[i - 16]!, 1);

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl(a, 5) + f + e + k + w[i]!) >>> 0;
      e = d;
      d = c;
      c = rotl(b, 30);
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  const words = [h0, h1, h2, h3, h4];
  for (let i = 0; i < 5; i++) outView.setUint32(i * 4, words[i]!);
  return out;
}

function rotl(value: number, bits: number): number {
  return ((value << bits) | (value >>> (32 - bits))) >>> 0;
}
