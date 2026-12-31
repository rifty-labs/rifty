import { buildPreviewPath, loopbackHost } from '@riftydev/io/internal/primitives';
import { LAST_FRAMES_MS, REALM_LOCK_PREFIX } from '../cross-realm/realm-life.ts';

export interface WebSocketBridgeInstrumentation {
  readonly eventPrefix?: string;
  readonly openFlag?: string;
  readonly lastMessageFlag?: string;
}

export interface WebSocketBridgeClientScriptOptions {
  readonly bridgeHosts?: readonly string[];
  /**
   * The port of the program whose page this is: the page is on `http://localhost:<previewPort>`
   * (ADR-0702). A URL with the site's own host (`location.host`) is that address; one with a loopback
   * name or the site's hostname and another port is that port's server. The server is told `Host` and
   * `Origin` as there. Other hosts keep the native WebSocket. Given, not read from the page's address:
   * a preview page takes the prefix off it (ADR-0690).
   */
  readonly previewPort?: number;
  /** HTTP preview pathname prefix; defaults to `/preview/` (ADR-0409). */
  readonly previewPrefix?: string;
  readonly instrumentation?: WebSocketBridgeInstrumentation;
}

/**
 * Browser-realm WebSocket constructor shim backed by the rifty WS bridge.
 *
 * The script is self-contained so hosts can inject it before framework dev
 * clients run. It preserves native WebSocket for URLs outside the configured
 * preview hosts. A `node:http` server hears its sockets through `bridgeCrossRealmPreview` on that port
 * (ADR-0732).
 */
export function webSocketBridgeClientScript(opts: WebSocketBridgeClientScriptOptions = {}): string {
  const bridgeHosts = [...new Set(opts.bridgeHosts ?? [])];
  const previewPort = opts.previewPort ?? null;
  const previewPath =
    previewPort === null ? '' : buildPreviewPath(previewPort, opts.previewPrefix).slice(0, -1);
  const eventPrefix = opts.instrumentation?.eventPrefix ?? '';
  const openFlag = opts.instrumentation?.openFlag ?? '';
  const lastMessageFlag = opts.instrumentation?.lastMessageFlag ?? '';
  // The build renames the script's local names: a `${…}` puts in a value, never code that names one.
  return `(function install() {
  // All it takes of the global, as properties of the global object, before a program's own scripts: a
  // top-level 'const URL' or 'class EventTarget' of a program is no property, nor is a fake clock put
  // there later. A Worker's program is in the script that loads this one: its names are there already. A
  // 'var' of one the Worker has from its prototype is empty until its line runs: 'navigator' and
  // 'structuredClone' are asked again, 'origin' is the address's.
  var {
    AbortController, Array, ArrayBuffer, Blob, BroadcastChannel, CloseEvent, CustomEvent, DOMException, Error,
    Event, EventTarget, JSON, Map, Math, MessageChannel, MessageEvent, MutationObserver, Number, Object, Promise,
    Proxy, Reflect, RegExp, String, TextEncoder, URL, WeakSet, clearTimeout, console, navigator, setTimeout,
    structuredClone
  } = this;
  if (!BroadcastChannel) return;
  // A Worker's top-level 'function URL() {}' took the browser's one before (C09): said, not mended. Not
  // 'console': it says it, unless it is the program's. A page has this first: what is there is not its program's.
  var theirs = [
    AbortController, Array, ArrayBuffer, Blob, BroadcastChannel, CloseEvent, CustomEvent, DOMException, Error,
    Event, EventTarget, JSON, Map, Math, MessageChannel, MessageEvent, MutationObserver, Number, Object, Promise,
    Proxy, Reflect, RegExp, String, TextEncoder, URL, WeakSet, clearTimeout, navigator, setTimeout,
    structuredClone
  ].filter((one) => typeof one == 'function' && !/\\[native code\\]\\s*\\}$/.test(install.toString.call(one)));
  if (!this.window && theirs[0]) console.error?.('[rifty] WebSocket: sockets may miss the project: the program has its own ' + theirs.map((one) => one.name));
  var scope = this.window || this;
  // What a relative address is resolved against. Read at each use: pushState changes it.
  function baseUrl() {
    return (scope.document && scope.document.baseURI) || (scope.location && scope.location.href) || 'http://localhost/';
  }
  // No site: a sandboxed page. It has neither locks nor a channel to the project.
  var origin = scope.origin || scope.location?.origin;
  var opaque = origin === 'null';
  // By origin: a 'srcdoc' or 'blob:' frame and a Worker have the site's, and no address of it.
  function page() {
    return new URL(origin && !opaque ? origin : baseUrl());
  }
  var previewPort = ${previewPort};
  // Chromium keeps the window of an empty document for the next one: that one is only watched. A page of
  // another port takes the window over from the bridge its parent or opener put there.
  var before = scope.__riftyWebSocketBridgeInstalled;
  if (before && before.port === previewPort) return before();
  var natives = before ? before.natives : {
    WebSocket: scope.WebSocket,
    Worker: scope.Worker,
    SharedWorker: scope.SharedWorker,
    open: scope.open,
    revokeObjectURL: URL.revokeObjectURL
  };
  // The document this was last told of. Another one that gets the window of an empty one, of a server:
  // its policy refused the script, so it has what the browser gives, not the bridge of the page before.
  var shown = scope.document;
  var define = (name, how) => Object.defineProperty(scope, name, { configurable: true, ...how });
  var served = () => /^http/.test(scope.location.protocol);
  function give(name, ours) {
    var set = (value) => define(name, { writable: true, value });
    if (!shown || served()) return set(ours);
    var get = () => scope.document !== shown && served() ? natives[name] : ours;
    define(name, { get, set });
  }
  watch.port = previewPort;
  watch.natives = natives;
  define('__riftyWebSocketBridgeInstalled', { value: watch });
  var NativeWebSocket = natives.WebSocket;
  var CHANNEL_PREFIX = 'rifty:ws:';
  // realm-life.ts, for this page.
  var realm = Math.random().toString(36).slice(2);
  var held = null;
  // Chromium refuses a lock it grants while a debugger pauses the page, as Playwright does at each window
  // a page opens. No timer runs in the pause: the next one is after it. Any other refusal is final:
  // the promise gives nothing.
  function lock(...request) {
    return (navigator || scope.navigator).locks.request(...request).catch((error) => {
      // Its text alone tells it: 'The provided callback is no longer runnable.'
      if (/runnable/.test(error))
        return new Promise((over) => setTimeout(over)).then(() => lock(...request));
    });
  }
  var REALM = ${JSON.stringify(REALM_LOCK_PREFIX)};
  function holdRealm() {
    return held ??= new Promise((resolve, reject) => {
      lock(REALM + realm, () => {
        resolve();
        return new Promise(() => {});
      }).then(reject);
    });
  }
  var bridgeHosts = ${JSON.stringify(bridgeHosts)};
  var previewPath = ${JSON.stringify(previewPath)};
  var eventPrefix = ${JSON.stringify(eventPrefix)};
  var openFlag = ${JSON.stringify(openFlag)};
  var lastMessageFlag = ${JSON.stringify(lastMessageFlag)};
  var notMade = "Failed to construct 'WebSocket': The ";
  function toWsUrl(raw) {
    var url;
    try {
      url = new URL(String(raw), baseUrl());
    } catch (_) {
      throw makeDomException(notMade + "URL '" + raw + "' is invalid.", 'SyntaxError');
    }
    if (url.protocol === 'http:') url.protocol = 'ws:';
    if (url.protocol === 'https:') url.protocol = 'wss:';
    return url;
  }
  function channelNameFor(url) {
    return CHANNEL_PREFIX + url.host + url.pathname;
  }
  function portChannelNameForPort(port) {
    return channelNameFor(new URL('ws://websocket-port.local:' + port + '/__rifty_ws'));
  }
  function portChannelNameFor(url) {
    var port = url.port || (url.protocol === 'wss:' ? '443' : '80');
    return portChannelNameForPort(port);
  }
  var loopback = new RegExp(${JSON.stringify(loopbackHost.source)}, 'i');
  // The page lives on http://localhost:<its port>, whatever site shows it (ADR-0702).
  function remapPort(url) {
    if (previewPort === null) return null;
    if (url.host === page().host) return previewPort;
    if (!loopback.test(url.hostname) && page().hostname !== url.hostname) return null;
    return url.port === '' ? (url.protocol === 'wss:' ? 443 : 80) : Number(url.port);
  }
  function shouldBridge(url) {
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return false;
    if (bridgeHosts.indexOf(url.hostname) !== -1) return true;
    return remapPort(url) !== null;
  }
  function guestFrameUrl(url) {
    var port = remapPort(url);
    if (port === null) return url.href;
    var clone = new URL(url.href);
    clone.protocol = 'ws:';
    clone.port = String(port);
    if (url.hostname === page().hostname) clone.hostname = 'localhost';
    // A page that keeps the prefix resolves a document-relative 'ws' against it — a path the guest
    // never serves. Strip it, exactly as the SW does for HTTP. Loopback URLs address the guest
    // directly; their path is literal.
    if (url.host === page().host && (url.pathname + '/').startsWith(previewPath + '/'))
      clone.pathname = url.pathname.slice(previewPath.length) || '/';
    return clone.href;
  }
  function pageOrigin() {
    return previewPort === null ? page().origin : new URL('http://localhost:' + previewPort).origin;
  }
  function makeCloseEvent(code, reason, wasClean) {
    try {
      return new CloseEvent('close', { code: code, reason: reason, wasClean: wasClean });
    } catch (_) {
      var ev = new Event('close');
      ev.code = code;
      ev.reason = reason;
      ev.wasClean = wasClean;
      return ev;
    }
  }
  function makeDomException(message, name) {
    try {
      return new DOMException(message, name);
    } catch (_) {
      var err = new Error(message);
      err.name = name;
      return err;
    }
  }
  function makeInvalidStateError(message) {
    return makeDomException(message, 'InvalidStateError');
  }
  function isValidProtocolToken(protocol) {
    return /^[!#$%&'*+\\-.^_\`|~0-9A-Za-z]+$/.test(protocol);
  }
  function normalizeProtocols(protocols) {
    var seen = Object.create(null);
    function add(protocol) {
      if (typeof protocol !== 'string' || !isValidProtocolToken(protocol)) {
        throw makeDomException(notMade + "subprotocol '" + String(protocol) + "' is invalid.", 'SyntaxError');
      }
      if (seen[protocol]) {
        throw makeDomException(notMade + "subprotocol '" + protocol + "' is duplicated.", 'SyntaxError');
      }
      seen[protocol] = true;
      return protocol;
    }
    if (Array.isArray(protocols)) {
      var out = [];
      for (var i = 0; i < protocols.length; i++) {
        out.push(add(protocols[i]));
      }
      return out;
    }
    if (typeof protocols === 'string') return [add(protocols)];
    return [];
  }
  function validateCloseParams(code, reason) {
    if (code !== 1000 && (code < 3000 || code > 4999)) {
      throw makeDomException("Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. " + code + ' is neither.', 'InvalidAccessError');
    }
    if (new TextEncoder().encode(reason).byteLength > 123) {
      throw makeDomException("Failed to execute 'close' on 'WebSocket': The message must not be greater than 123 bytes.", 'SyntaxError');
    }
  }
  function arrayBufferFromBinary(data) {
    if (data instanceof ArrayBuffer) return data;
    if (ArrayBuffer.isView(data)) {
      return data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
    }
    return null;
  }
  function messageDataForBinaryType(data, binaryType) {
    var ab = arrayBufferFromBinary(data);
    if (!ab) return data;
    if (binaryType === 'arraybuffer') return ab;
    return Blob ? new Blob([ab]) : ab;
  }
  function byteLengthOf(data) {
    if (typeof data === 'string') return new TextEncoder().encode(data).byteLength;
    if (Blob && data instanceof Blob) return data.size;
    if (data instanceof ArrayBuffer) return data.byteLength;
    if (ArrayBuffer.isView(data)) return data.byteLength;
    return 0;
  }
  function postOutgoingData(socket, data) {
    if (!socket.__activeChannel) return;
    // FIFO queue: Blob payloads must be read async (arrayBuffer()), but a real
    // WebSocket still delivers frames in call order. Buffering every frame
    // behind a pending Blob keeps that order and makes bufferedAmount honest.
    // Behind a Blob being read: as it is now, the program may change the buffer or transfer it.
    // Of a view its own bytes: a clone holds the whole buffer under it.
    if (socket.__sendPumping && !(data instanceof Blob))
      data = ArrayBuffer.isView(data) ? arrayBufferFromBinary(data) : (structuredClone || scope.structuredClone)(data);
    socket.bufferedAmount += byteLengthOf(data);
    socket.__sendQueue.push(data);
    drainSendQueue(socket);
  }
  // close() enters CLOSING at once; its Close goes out behind the sends taken before it (Chromium).
  function drainSendQueue(socket) {
    if (socket.__sendPumping) return;
    while (socket.__sendQueue.length) {
      if (!socket.__activeChannel) return;
      var item = socket.__sendQueue[0];
      if (Blob && item instanceof Blob) {
        socket.__sendPumping = true;
        item.arrayBuffer().then(function (buffer) {
          socket.__sendQueue.shift();
          socket.bufferedAmount -= item.size;
          socket.__sendPumping = false;
          if (socket.__activeChannel) {
            socket.__activeChannel.postMessage({ type: 'msg', cid: socket.__cid, data: buffer });
          }
          drainSendQueue(socket);
        }, function () {
          socket.__sendPumping = false;
          if (!socket.__activeChannel) return;
          // Failed as Chromium fails it: Close 1001, then the end of the connection; nothing behind the Blob goes.
          for (var code of [1001, 1006])
            socket.__activeChannel.postMessage({ type: 'close', cid: socket.__cid, code: code, from: 'client' });
          socket.readyState = RiftyBridgeWebSocket.CLOSED;
          emit(socket, new Event('error'));
          emit(socket, makeCloseEvent(1006, '', false));
          socket.__cleanup();
        });
        return;
      }
      socket.__sendQueue.shift();
      socket.bufferedAmount -= byteLengthOf(item);
      socket.__activeChannel.postMessage({ type: 'msg', cid: socket.__cid, data: item });
    }
    if (socket.__closeFrame) socket.__sendClose();
  }
  function emit(socket, event) {
    var handler = socket['on' + event.type];
    if (typeof handler === 'function') {
      try { handler.call(socket, event); } catch (err) { setTimeout(function () { throw err; }, 0); }
    }
    socket.dispatchEvent(event);
  }
  function publish(kind, payload) {
    if (kind === 'open' && openFlag) {
      try { scope[openFlag] = true; } catch (_) {}
    }
    if (kind === 'message' && lastMessageFlag) {
      try {
        scope[lastMessageFlag] = typeof payload === 'string' ? JSON.parse(payload) : payload;
      } catch (_) {
        try { scope[lastMessageFlag] = payload; } catch (_) {}
      }
    }
    if (!eventPrefix) return;
    try {
      var eventName = eventPrefix + ':' + kind;
      var detail = payload;
      if (kind === 'message' && typeof payload === 'string') {
        try { detail = JSON.parse(payload); } catch (_) {}
      }
      scope.dispatchEvent(new CustomEvent(eventName, { detail: detail }));
    } catch (_) {}
  }
  var states = { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 };
  class RiftyBridgeWebSocket extends EventTarget {
    constructor(rawUrl, protocols) {
      super();
      var target = toWsUrl(rawUrl);
      if (!shouldBridge(target)) {
        if (!NativeWebSocket) throw new Error('Native WebSocket is not available');
        return new NativeWebSocket(rawUrl, protocols);
      }
      this.url = target.href;
      // .url reports the browser-resolved URL (native parity); the OPEN frame
      // carries the one the page has on localhost.
      this.__frameUrl = guestFrameUrl(target);
      this.__frameOrigin = pageOrigin();
      // On a site with TLS it is the scheme of the site, which a program copies from its page.
      this.__tls = remapPort(target) !== null && target.protocol === 'wss:' && page().protocol !== 'https:';
      this.protocol = '';
      this.extensions = '';
      this.binaryType = 'blob';
      this.bufferedAmount = 0;
      Object.assign(this, states);
      this.readyState = RiftyBridgeWebSocket.CONNECTING;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      this.__cid = 'ws-' + Math.random().toString(36).slice(2, 10);
      this.__protocols = normalizeProtocols(protocols);
      this.__channels = [];
      this.__activeChannel = null;
      this.__closeTimer = null;
      this.__sendQueue = [];
      this.__sendPumping = false;
      this.__closeFrame = null;
      this.__onMessage = (e) => this.__handleMessage(e);
      this.__over = new AbortController();
      this.__opening = true;
      if (opaque) console.error('[rifty] WebSocket: a page or Worker without an origin (a sandboxed frame) does not reach the project: ' + target.href);
      if (opaque) {
        setTimeout(() => this.__lost());
        return;
      }
      // Explicit bridgeHosts keep the legacy host+path / URL-port discovery
      // pair; a preview page's sockets go by the port they have on localhost.
      var names;
      if (bridgeHosts.indexOf(target.hostname) !== -1) {
        names = [channelNameFor(target), portChannelNameFor(target)];
      } else {
        names = [portChannelNameForPort(remapPort(target))];
      }
      for (var i = 0; i < names.length; i++) {
        if (names.indexOf(names[i]) !== i) continue;
        var channel = new BroadcastChannel(names[i]);
        channel.addEventListener('message', this.__onMessage);
        this.__channels.push(channel);
      }
      // The lock may come late: given up by then, the socket is nobody's.
      holdRealm().then(() => {
        if (this.readyState) return;
        this.__tell = () => {
          for (var channel of this.__channels) channel.postMessage({
            type: 'open',
            cid: this.__cid,
            url: this.__frameUrl,
            tls: this.__tls,
            headers: ['Origin', this.__frameOrigin],
            protocols: this.__protocols,
            realm: realm
          });
        };
        this.__tell();
        // Not before: a server refuses a socket it is asked of and has not heard of.
        this.__ask(names[names.length - 1]);
      }, () => this.__lost());
    }
    // The lock tells whether a server is there, not the clock: one that computes is waited for.
    __ask(name) {
      this.__connectTimer = setTimeout(async () => {
        var there = await lock(name, { mode: 'shared', ifAvailable: true }, (lock) => lock === null);
        if (this.readyState || this.__accepted) return;
        if (!there) return this.__lost();
        for (var i = 0; i < this.__channels.length; i++)
          this.__channels[i].postMessage({ type: 'probe', cid: this.__cid });
        this.__ask(name);
      }, 1000);
    }
    __lost() {
      if (this.readyState === RiftyBridgeWebSocket.CLOSED) return;
      this.readyState = RiftyBridgeWebSocket.CLOSED;
      if (this.__opening) emit(this, new Event('error'));
      emit(this, makeCloseEvent(1006, '', false));
      this.__cleanup();
    }
    __channelFromEvent(e) {
      for (var i = 0; i < this.__channels.length; i++) {
        if (this.__channels[i] === e.currentTarget) return this.__channels[i];
      }
      return this.__activeChannel || this.__channels[0] || null;
    }
    __closeInactiveChannels() {
      for (var i = this.__channels.length - 1; i >= 0; i--) {
        var channel = this.__channels[i];
        if (channel === this.__activeChannel) continue;
        channel.removeEventListener('message', this.__onMessage);
        channel.close();
        this.__channels.splice(i, 1);
      }
    }
    __handleMessage(e) {
      var f = e.data;
      // The host that passes sockets on came after the 'open'.
      if (f && f.type === 'host' && this.__tell && !this.__accepted) this.__tell();
      if (!f || f.cid !== this.__cid) return;
      if (f.type === 'accept' && !this.__accepted) {
        this.__accepted = true;
        clearTimeout(this.__connectTimer);
        // Its process died: the lock goes with it.
        lock(REALM + f.realm, { signal: this.__over.signal }, () => {
          setTimeout(() => this.__lost(), ${LAST_FRAMES_MS});
        });
        return;
      }
      if (f.type === 'open-ack' && this.readyState === RiftyBridgeWebSocket.CONNECTING) {
        clearTimeout(this.__connectTimer);
        this.__activeChannel = this.__channelFromEvent(e);
        this.__closeInactiveChannels();
        this.protocol = f.protocol || '';
        this.readyState = RiftyBridgeWebSocket.OPEN;
        this.__opening = false;
        publish('open');
        emit(this, new Event('open'));
        return;
      }
      if (f.type === 'msg' && this.readyState === RiftyBridgeWebSocket.OPEN) {
        if (f.opcode === 9) {
          var pongTarget = this.__activeChannel || this.__channels[0];
          if (pongTarget) pongTarget.postMessage({ type: 'msg', cid: this.__cid, data: f.data, opcode: 10 });
          return;
        }
        if (f.opcode === 10) return;
        publish('message', f.data);
        emit(this, new MessageEvent('message', { data: messageDataForBinaryType(f.data, this.binaryType) }));
        return;
      }
      if (f.type === 'reply') return this.__lost();
      if (f.type === 'close' && f.from === 'server') {
        if (this.readyState === RiftyBridgeWebSocket.CLOSED) return;
        var closeCode = f.code === undefined ? 1000 : f.code;
        if (closeCode === 1006 || this.__opening) return this.__lost();
        this.readyState = RiftyBridgeWebSocket.CLOSED;
        emit(this, makeCloseEvent(closeCode, f.reason || '', true));
        this.__cleanup();
      }
    }
    send(data) {
      if (this.readyState === RiftyBridgeWebSocket.CONNECTING) {
        throw makeInvalidStateError("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.");
      }
      if (this.readyState !== RiftyBridgeWebSocket.OPEN) return;
      postOutgoingData(this, data);
    }
    close(code, reason) {
      if (code === undefined && reason === undefined) {
        code = 1005;
        reason = '';
      } else {
        code = Math.trunc(code) || 0;
        reason = reason === undefined ? '' : String(reason);
        validateCloseParams(code, reason);
      }
      if (this.readyState > RiftyBridgeWebSocket.OPEN) return;
      this.readyState = RiftyBridgeWebSocket.CLOSING;
      this.__closeFrame = { type: 'close', cid: this.__cid, code: code, reason: reason, from: 'client' };
      if (!this.__opening) return void drainSendQueue(this);
      this.__sendClose();
      // Its cleanup tells a server that ponders the upgrade.
      setTimeout(() => this.__lost());
    }
    __sendClose() {
      var targets = this.__activeChannel ? [this.__activeChannel] : this.__channels;
      for (var i = 0; i < targets.length; i++) targets[i].postMessage(this.__closeFrame);
      this.__closeFrame = null;
      // As long as Chromium waits. A peer that named no realm may be gone: 'close' has to come.
      this.__closeTimer = setTimeout(() => {
        if (this.readyState === RiftyBridgeWebSocket.CLOSING) this.__lost();
      }, this.__accepted ? 60000 : 1000);
    }
    __cleanup() {
      clearTimeout(this.__connectTimer);
      clearTimeout(this.__closeTimer);
      this.__over.abort();
      for (var i = 0; i < this.__channels.length; i++) {
        this.__channels[i].removeEventListener('message', this.__onMessage);
        // Given up before an answer: a server that still ponders the upgrade learns it.
        if (!this.__activeChannel) {
          this.__channels[i].postMessage({ type: 'close', cid: this.__cid, code: 1006, from: 'client' });
        }
        this.__channels[i].close();
      }
      this.__channels = [];
      this.__activeChannel = null;
      this.__sendQueue = [];
      this.__sendPumping = false;
    }
  }
  Object.assign(RiftyBridgeWebSocket, states);
  give('WebSocket', RiftyBridgeWebSocket);

  // A Worker made from a blob whose text names WebSocket runs this first (Vite waits for its server in
  // one): a load before the program's text, so it stays one script with its lines. Any other Worker is
  // not touched, nor is one whose text cannot be read; where a policy forbids the load, there is no bridge.
  // As they are now: a page may patch them, to wait or to report.
  var Request = scope.XMLHttpRequest;
  var openRequest = Request && Request.prototype.open;
  var sendRequest = Request && Request.prototype.send;
  var bridgeUrl;
  var makeUrl = URL.createObjectURL;
  var dropUrl = natives.revokeObjectURL;
  // By kind and the program's address: ours, dropped with it. Kept after that: a SharedWorker still
  // answers at it.
  var made = new Map();
  URL.revokeObjectURL = function revokeObjectURL(url) {
    dropUrl.apply(URL, arguments);
    url = String(url);
    // A Worker that drops its own address (Vite's '?worker&inline') means the program's.
    if (watch.blob && url === scope.location.href && !scope.location.hash) dropUrl.call(URL, watch.blob);
    blobWorkers.drop(url);
  };
  function isStrict(text) {
    var at = 0;
    var line;
    function take(part) {
      part.lastIndex = at;
      var m = part.exec(text);
      if (m) at = part.lastIndex;
      return m && m[0];
    }
    function skip() {
      line = false;
      for (var m; (m = take(/\\s+|\\/\\/.*|\\/\\*[^]*?\\*\\//y)); ) line = line || /[\\r\\n]/.test(m);
    }
    for (;;) {
      skip();
      var directive = take(/'(?:[^'\\\\\\n]|\\\\[^])*'|"(?:[^"\\\\\\n]|\\\\[^])*"/y);
      if (!directive) return false;
      skip();
      // It ends at ';', '}', the end, or a line break no operator follows.
      if (!take(/;/y) && at < text.length && text[at] !== '}' && (!line || /[-+*\\/%&|^<>=?:.,([\`]/.test(text[at]))) return false;
      if (directive.slice(1, -1) === 'use strict') return true;
    }
  }
  function withBridge(url, kind) {
    var at = url.split('#');
    var ours = made.get(kind + at[0]);
    if (!ours) {
      var program = new Request();
      try {
        openRequest.call(program, 'GET', at[0], false);
        sendRequest.call(program);
      } catch (_) {
        return url;
      }
      var text = program.responseText.replace(/^#!.*/, '');
      if (!/WebSocket/.test(text)) return url;
      // A module has no 'this', and no program's name in its scope.
      bridgeUrl = bridgeUrl || makeUrl.call(URL, new Blob(['(' + install + ').call(this || globalThis);'], { type: 'text/javascript' }));
      var bridge = JSON.stringify(bridgeUrl);
      var blob = JSON.stringify(at[0]);
      // What goes before the program's text names nothing: its top-level names are there from the start.
      // A module's are its own, but for one that is imported: kept until the page goes, as the bridge's
      // own, since it is imported after the page may drop the program's address. A 'function
      // importScripts' of the program is the global's own: then the prototype's ('var __proto__' takes
      // that way).
      var tag = kind === 'module' && makeUrl.call(URL, new Blob(['globalThis.__riftyWebSocketBridgeInstalled.blob=' + blob + ';'], { type: 'text/javascript' }));
      ours = makeUrl.call(URL, new Blob([
        tag ? 'import ' + bridge + ';import ' + JSON.stringify(tag) + ';' : (isStrict(text) ? '"use strict";' : '') + 'try{((i)=>(i+"").includes("[native code]")?i:this.__proto__.__proto__.importScripts)(this.importScripts).call(this,' + bridge + ');this.__riftyWebSocketBridgeInstalled.blob=' + blob + '}catch(_){}',
        text
      ], { type: (program.getResponseHeader('content-type') || '').split(';')[0] }));
      made.set(kind + at[0], ours);
    }
    at[0] = ours;
    return at.join('#');
  }
  // A frame of the same server asks its parent: a SharedWorker is one for all, by its address.
  var blobWorkers;
  try { blobWorkers = scope.parent !== scope && scope.parent.__riftyBlobWorkers; } catch (_) {}
  if (!blobWorkers || blobWorkers.port !== previewPort) blobWorkers = {
    port: previewPort,
    withBridge: withBridge,
    drop: function (url) {
      ['classic', 'module'].forEach(function (kind) {
        if (made.has(kind + url)) dropUrl.call(URL, made.get(kind + url));
      });
    }
  };
  give('__riftyBlobWorkers', blobWorkers);
  ['Worker', 'SharedWorker'].forEach(function (name) {
    var Native = natives[name];
    if (!Native) return;
    give(name, Native.prototype.constructor = new Proxy(Native, {
      construct: function (target, args, newTarget) {
        // Not a TrustedScriptURL: a string of ours is none.
        var url = scope.TrustedScriptURL && args[0] instanceof scope.TrustedScriptURL ? '' : String(args[0]).trim();
        if (/^blob:/i.test(url)) {
          args[0] = blobWorkers.withBridge(url, args[1] && args[1].type === 'module' ? 'module' : 'classic');
          // The Service Worker asks whose a Worker is (preview-address-script.ts), also long after its address
          // was revoked, and nobody tells when it ends: 65 characters a Worker, until the page goes.
          blobWorkers[args[0].split('#')[0]] = 1;
        }
        return Reflect.construct(target, args, newTarget);
      }
    }));
  });
  // A document the page makes itself ('about:blank', 'srcdoc', 'blob:', 'document.write') comes from no
  // server: its parent or opener puts this script in, before any of its own.
  var listen = EventTarget.prototype.addEventListener;
  var observer;
  var tried = new WeakSet();
  function enter(win) {
    // What cannot be read is another site's.
    try {
      var doc = win.document;
      listen.call(win, 'pagehide', left);
      if (!/^(about|blob):$/.test(win.location.protocol)) return;
      if (win.__riftyWebSocketBridgeInstalled) return win.__riftyWebSocketBridgeInstalled();
      var box = win.frameElement && win.frameElement.getAttribute('sandbox');
      // Runs no script, and says so in the console.
      if (typeof box === 'string' && !/allow-scripts/i.test(box)) return;
      // Once: the page's policy or Trusted Types may refuse it, and tell the page and the console each time.
      if (tried.has(doc)) return;
      tried.add(doc);
      var script = doc.createElementNS('http://www.w3.org/1999/xhtml', 'script');
      script.textContent = '(' + install + ').call(this);';
      (doc.head || doc.documentElement || doc).append(script);
      script.remove();
    } catch (_) {}
  }
  // The next document is there one task later, and none of its scripts has run.
  function left(event) {
    var win = event.currentTarget;
    var next = new MessageChannel();
    next.port1.onmessage = function () {
      next.port1.close();
      enter(win);
    };
    next.port2.postMessage(0);
  }
  // An empty frame's comes at once, while the page still adds it.
  function loaded(event) {
    if (event.target.contentWindow) enter(event.target.contentWindow);
  }
  function look() {
    // By index: a page may have a 'length' of its own, and its nodes are many.
    for (var i = 0; scope[i]; i++) enter(scope[i]);
  }
  // Again for a window's next document, and after 'document.open()', which takes the listener off.
  function watch() {
    if (!scope.document) return;
    shown = scope.document;
    listen.call(scope.document, 'load', loaded, true);
    observer = observer || new MutationObserver(look);
    observer.observe(scope.document, { childList: true, subtree: true });
    look();
  }
  watch();
  if (scope.document) give('open', new Proxy(natives.open, {
    apply: function (target, self, args) {
      var win = Reflect.apply(target, self, args);
      if (win) enter(win);
      return win;
    }
  }));
}).call(globalThis);`;
}
