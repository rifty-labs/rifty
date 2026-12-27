// Generated from packages/service-worker/src/sw.ts — do not edit. Source of truth: ADR 0016.
"use strict";
(() => {
  // ../../packages/io/src/preview-protocol.ts
  var DEFAULT_PREVIEW_PREFIX = "/preview/";
  var PREVIEW_TRANSPORT_ERROR_HEADER = "x-rifty-preview-error";
  var PREVIEW_PREFIX_RE = /^\/preview\/(\d+)(\/.*)?$/;
  function normalizePreviewPrefix(value) {
    if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//") || // biome-ignore lint/suspicious/noControlCharactersInRegex: reject raw controls before URL parsing strips them.
    /[\\?#\u0000-\u001f\u007f]|%2f|%5c/i.test(value)) {
      throw new TypeError("previewPrefix must be an absolute pathname without encoded separators");
    }
    const path = new URL(value.endsWith("/") ? value : `${value}/`, "http://localhost").pathname;
    if (path.startsWith("//")) throw new TypeError("previewPrefix must have one leading slash");
    return path;
  }
  function previewPrefixPattern(prefix = DEFAULT_PREVIEW_PREFIX) {
    const normalized = normalizePreviewPrefix(prefix);
    if (normalized === DEFAULT_PREVIEW_PREFIX) return PREVIEW_PREFIX_RE;
    const escaped = normalized.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped}(\\d+)(/.*)?$`);
  }
  function synthesizePreviewUrl(path, port) {
    const host = port === void 0 ? "localhost" : `localhost:${port}`;
    return `http://${host}${path}`;
  }
  function parsePreviewPath(path, prefix = DEFAULT_PREVIEW_PREFIX) {
    const m = previewPrefixPattern(prefix).exec(path);
    if (!m) return null;
    const port = Number.parseInt(m[1], 10);
    const rest = m[2] ?? "/";
    return { port, rest };
  }
  var PREVIEW_ADDRESS_TIMING = "rifty-preview-address-v1";
  var PREVIEW_OPENER_ASK = "rifty:preview:opener/v1";
  var PREVIEW_CHILD_CLAIM = "rifty:preview:child/v1";
  var PREVIEW_PAGE_LISTENS = "rifty:preview:listens/v1";
  var PREVIEW_PAGE_LEFT = "rifty:preview:left/v1";

  // ../../packages/service-worker/src/protocol.ts
  var SW_FRAME_VERSION = "1";
  var SW_ROUTING_VERSION = "9";
  var SW_PING = "__rifty_sw_ping__";
  var SW_PONG = "__rifty_sw_pong__";
  var SW_PREVIEW_READY = "rifty:preview:ready";
  var SW_PREVIEW_GOODBYE = "rifty:preview:goodbye";
  var SW_PREVIEW_REQUEST = "rifty:preview:request";
  var SW_CLAIM = "rifty:sw:claim";
  function createTransportErrorToken() {
    if (typeof globalThis.crypto?.randomUUID === "function") {
      return globalThis.crypto.randomUUID();
    }
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  var SW_ERROR_PROTOCOL_VERSION_MISMATCH = "PROTOCOL_VERSION_MISMATCH";

  // ../../packages/service-worker/src/owner-resolver.ts
  var fallbackWarned = /* @__PURE__ */ new WeakSet();
  var FirstWindowOwnerResolver = class {
    async resolveOwner(scope, _request, clientId) {
      if (clientId) {
        const direct = await scope.clients.get(clientId);
        if (direct) return direct;
      }
      const all = await scope.clients.matchAll({
        type: "window",
        includeUncontrolled: false
      });
      if (all.length === 0) return null;
      if (!fallbackWarned.has(scope)) {
        fallbackWarned.add(scope);
        console.warn(
          "[rifty/service-worker] preview fetch had no clientId; falling back to first controlled window"
        );
      }
      return all[0] ?? null;
    }
  };

  // ../../packages/service-worker/src/ready-clients.ts
  var defaultLogger = {
    warn(msg) {
      console.warn(msg);
    }
  };
  function createReadyClientsRegistry(logger = defaultLogger) {
    const ready = /* @__PURE__ */ new Set();
    const waiters = /* @__PURE__ */ new Map();
    const mismatched = /* @__PURE__ */ new Set();
    const warned = /* @__PURE__ */ new Set();
    const ownerTokens = /* @__PURE__ */ new Map();
    const portsByClient = /* @__PURE__ */ new Map();
    let nextRequestIdCounter = 1;
    function markReady(id) {
      ready.add(id);
      const waiterSet = waiters.get(id);
      if (waiterSet) {
        for (const w of waiterSet) w.resolve();
        waiters.delete(id);
      }
    }
    function markGoodbye(id) {
      ready.delete(id);
      ownerTokens.delete(id);
      portsByClient.delete(id);
      const waiterSet = waiters.get(id);
      if (waiterSet) {
        for (const w of waiterSet) {
          w.reject(new Error("client departed during handshake"));
        }
        waiters.delete(id);
      }
    }
    function failWaitersWithMismatch(id) {
      const waiterSet = waiters.get(id);
      if (waiterSet) {
        for (const w of waiterSet) w.reject(new Error("protocol version mismatch"));
        waiters.delete(id);
      }
    }
    return {
      isReady(id) {
        return ready.has(id);
      },
      isMismatched(id) {
        return mismatched.has(id);
      },
      ownerToken(id) {
        return ownerTokens.get(id);
      },
      readyOwnersOfPort(port) {
        const owners = [];
        for (const [id, ports] of portsByClient) {
          if (ready.has(id) && ports.has(port)) owners.push(id);
        }
        return owners;
      },
      clientAdvertisedPorts(id) {
        return ready.has(id) && (portsByClient.get(id)?.size ?? 0) > 0;
      },
      clientOwnsPort(id, port) {
        return ready.has(id) && (portsByClient.get(id)?.has(port) ?? false);
      },
      waitForReady(id, timeoutMs) {
        if (mismatched.has(id)) return Promise.resolve("mismatch");
        if (ready.has(id)) return Promise.resolve("ready");
        return new Promise((resolve) => {
          let timer = null;
          const waiter = {
            resolve: () => {
              if (timer !== null) clearTimeout(timer);
              resolve("ready");
            },
            reject: (err) => {
              if (timer !== null) clearTimeout(timer);
              resolve(err.message === "protocol version mismatch" ? "mismatch" : "timeout");
            }
          };
          const set = waiters.get(id) ?? /* @__PURE__ */ new Set();
          set.add(waiter);
          waiters.set(id, set);
          timer = setTimeout(() => {
            const s = waiters.get(id);
            if (s) {
              s.delete(waiter);
              if (s.size === 0) waiters.delete(id);
            }
            resolve("timeout");
          }, timeoutMs);
        });
      },
      handleMessage(clientId, data) {
        const type = data?.type;
        if (type !== SW_PREVIEW_READY && type !== SW_PREVIEW_GOODBYE) return;
        const frameOk = data.frameVersion === SW_FRAME_VERSION;
        const routingOk = data.routingVersion === SW_ROUTING_VERSION;
        if (!frameOk || !routingOk) {
          if (!warned.has(clientId)) {
            warned.add(clientId);
            const drifted = [];
            if (!frameOk) drifted.push("frame");
            if (!routingOk) drifted.push("routing");
            logger.warn(
              `[rifty/service-worker] protocol version mismatch from client ${clientId} (${drifted.join(
                "+"
              )}): got frame=${String(data.frameVersion)} routing=${String(
                data.routingVersion
              )}, want frame=${SW_FRAME_VERSION} routing=${SW_ROUTING_VERSION}`
            );
          }
          mismatched.add(clientId);
          failWaitersWithMismatch(clientId);
          return;
        }
        const ports = Array.isArray(data.ports) ? data.ports.filter((p) => Number.isInteger(p)) : [];
        if (type === SW_PREVIEW_READY) {
          if (typeof data.ownerToken === "string" && data.ownerToken.length > 0) {
            ownerTokens.set(clientId, data.ownerToken);
          }
          if (ports.length > 0) {
            const set = portsByClient.get(clientId) ?? /* @__PURE__ */ new Set();
            for (const p of ports) set.add(p);
            portsByClient.set(clientId, set);
          }
          markReady(clientId);
        } else if (ports.length > 0) {
          const set = portsByClient.get(clientId);
          if (set) {
            for (const p of ports) set.delete(p);
          }
          if (!set || set.size === 0) markGoodbye(clientId);
        } else {
          markGoodbye(clientId);
        }
      },
      nextRequestId() {
        return nextRequestIdCounter++;
      }
    };
  }

  // ../../packages/service-worker/src/owner-binding-window.ts
  var FirstWindowOwnerBinding = class {
    #resolver;
    #logger;
    #isUntrustedSource;
    #isSettling;
    #readiness = /* @__PURE__ */ new WeakMap();
    #registries = /* @__PURE__ */ new WeakMap();
    constructor(opts = {}) {
      this.#resolver = opts.resolver ?? new FirstWindowOwnerResolver();
      this.#logger = opts.logger;
      this.#isUntrustedSource = opts.isUntrustedSource;
      this.#isSettling = opts.isSettling;
    }
    async resolveOwner(scope, request, clientId, port) {
      for (; ; ) {
        const owner = await this.#resolveNow(scope, request, clientId, port);
        if (owner || !this.#isSettling?.()) return owner;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    async #resolveNow(scope, request, clientId, port) {
      let owner = await this.#resolver.resolveOwner(scope, request, clientId);
      if (!clientId && owner && await this.#isUntrusted(owner)) {
        const host = await this.#hostWindow(scope);
        if (!host) return owner;
        owner = host;
      }
      const registry = this.#registries.get(scope);
      if (clientId || !owner) {
        if (owner && registry?.clientAdvertisedPorts(owner.id) && !registry.clientOwnsPort(owner.id, port)) {
          return null;
        }
        return owner;
      }
      const portRes = await this.#resolvePortWindows(scope, port);
      if (portRes.kind === "unique") return portRes.client;
      if (portRes.kind === "multiple") return null;
      if (registry?.clientAdvertisedPorts(owner.id)) return null;
      const readiness = this.#readiness.get(scope);
      if (!readiness || readiness.isReady(owner.id) || readiness.isMismatched(owner.id)) {
        return owner;
      }
      const windows = await scope.clients.matchAll({
        type: "window",
        includeUncontrolled: false
      });
      return windows.find(
        (candidate) => (!("type" in candidate) || candidate.type === "window") && readiness.isReady(candidate.id) && !registry?.clientAdvertisedPorts(candidate.id)
      ) ?? (this.#isSettling?.() ? null : owner);
    }
    #isUntrusted(client) {
      return this.#isUntrustedSource?.(client.id, client.url) ?? false;
    }
    async #hostWindow(scope) {
      for (const client of await scope.clients.matchAll({ type: "window" }))
        if (!await this.#isUntrusted(client)) return client;
      return null;
    }
    // ADR-0160: which ready windows advertised `port`. 'unique' carries the only
    // live one; 'multiple' = ambiguous (503); 'none' = no port-keyed owner ->
    // legacy fallback.
    async #resolvePortWindows(scope, port) {
      const registry = this.#registries.get(scope);
      if (!registry) return { kind: "none" };
      const ids = registry.readyOwnersOfPort(port);
      if (ids.length === 0) return { kind: "none" };
      const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: false });
      const byId = new Map(windows.map((w) => [w.id, w]));
      const live = ids.map((id) => byId.get(id)).filter((c) => !!c && (!("type" in c) || c.type === "window"));
      if (live.length === 0) return { kind: "none" };
      if (live.length === 1) return { kind: "unique", client: live[0] };
      return { kind: "multiple" };
    }
    subscribeReadiness(scope) {
      const registry = this.#logger !== void 0 ? createReadyClientsRegistry(this.#logger) : createReadyClientsRegistry();
      this.#registries.set(scope, registry);
      const authWarned = /* @__PURE__ */ new Set();
      const logger = this.#logger;
      const messageHandler = (event) => {
        const ev = event;
        const data = ev.data;
        if (!data || typeof data !== "object" || typeof data.type !== "string") return;
        if (data.type !== SW_PREVIEW_READY && data.type !== SW_PREVIEW_GOODBYE) return;
        const source = ev.source;
        const sourceId = source && "id" in source ? source.id : null;
        if (!sourceId) return;
        const settle = (untrusted2) => {
          if (!untrusted2) {
            registry.handleMessage(sourceId, data);
            return;
          }
          if (authWarned.has(sourceId)) return;
          authWarned.add(sourceId);
          logger?.warn(
            `[rifty/service-worker] rejected preview handshake from preview-document client ${sourceId} (anti-hijack)`
          );
        };
        const untrusted = this.#isUntrustedSource?.(sourceId, source?.url);
        if (untrusted instanceof Promise) ev.waitUntil(untrusted.then(settle));
        else settle(untrusted);
      };
      scope.addEventListener("message", messageHandler);
      const readiness = {
        isReady: (id) => registry.isReady(id),
        isMismatched: (id) => registry.isMismatched(id),
        ownerToken: (id) => registry.ownerToken(id),
        // Returns the registry promise directly — simplest form. The old
        // fixed-microtask-turn invariant is dropped (ADR-0125): handshake tests
        // flush a turn budget, not an exact count, so wrapper unwrap ticks are
        // not observable.
        //
        // The window registry has no separate "gone" signal: a window teardown
        // arrives as a goodbye, which {@link createReadyClientsRegistry}
        // surfaces as `'timeout'` for backward compat. The contract reserves
        // `'gone'` for explicit owner-departed signals, which the window binding
        // can never distinguish from a plain timeout. Worker bindings do emit it.
        waitForReady: (id, timeoutMs) => registry.waitForReady(id, timeoutMs),
        nextRequestId: () => registry.nextRequestId()
      };
      this.#readiness.set(scope, readiness);
      const readinessByScope = this.#readiness;
      const registriesByScope = this.#registries;
      return {
        readiness,
        teardown() {
          scope.removeEventListener("message", messageHandler);
          readinessByScope.delete(scope);
          registriesByScope.delete(scope);
        }
      };
    }
  };

  // ../../packages/service-worker/src/owner-binding-worker.ts
  var defaultLogger2 = {
    warn(msg) {
      console.warn(msg);
    }
  };
  function createState() {
    return {
      ready: /* @__PURE__ */ new Set(),
      mismatched: /* @__PURE__ */ new Set(),
      warned: /* @__PURE__ */ new Set(),
      portOwners: /* @__PURE__ */ new Map(),
      ownerPorts: /* @__PURE__ */ new Map(),
      waiters: /* @__PURE__ */ new Map(),
      requestIdCounter: 1
    };
  }
  function resolveWaiters(state, ownerId, outcome) {
    const set = state.waiters.get(ownerId);
    if (!set) return;
    for (const w of set) w.resolve(outcome);
    state.waiters.delete(ownerId);
  }
  function routeKey(ownerToken, port) {
    return `${ownerToken}\0${port}`;
  }
  function routeKeyPort(key) {
    const i = key.lastIndexOf("\0");
    if (i === -1) return null;
    const port = Number.parseInt(key.slice(i + 1), 10);
    return Number.isInteger(port) ? port : null;
  }
  function dropOwner(state, ownerId) {
    state.ready.delete(ownerId);
    const keys = state.ownerPorts.get(ownerId);
    if (keys) {
      for (const key of keys) {
        if (state.portOwners.get(key) === ownerId) {
          state.portOwners.delete(key);
        }
      }
      state.ownerPorts.delete(ownerId);
    }
  }
  function dropPorts(state, ownerId, ownerToken, ports) {
    const keys = state.ownerPorts.get(ownerId);
    if (!keys) return;
    for (const port of ports) {
      const key = routeKey(ownerToken, port);
      if (state.portOwners.get(key) === ownerId) {
        state.portOwners.delete(key);
      }
      keys.delete(key);
    }
    if (keys.size === 0) {
      state.ownerPorts.delete(ownerId);
      state.ready.delete(ownerId);
    }
  }
  var WorkerOwnerBinding = class {
    #logger;
    #states = /* @__PURE__ */ new WeakMap();
    constructor(opts = {}) {
      this.#logger = opts.logger ?? defaultLogger2;
    }
    async resolveOwner(scope, _request, ownerToken, port) {
      const state = this.#states.get(scope);
      if (!state) return null;
      if (!ownerToken) return null;
      const ownerId = state.portOwners.get(routeKey(ownerToken, port));
      if (!ownerId) return null;
      const client = await scope.clients.get(ownerId) ?? null;
      if (!client) {
        dropOwner(state, ownerId);
        resolveWaiters(state, ownerId, "gone");
        return null;
      }
      return client;
    }
    /**
     * Which live Workers claim `port` across ALL owner tokens — the
     * copied-top-level fast path (ADR-0125). `'unique'` carries the only live
     * claimant; `'multiple'` = ambiguous, caller refuses (503); `'none'` = fall
     * back to window resolution. Side effect: dead claimants are dropped and
     * their in-flight `waitForReady` waiters resolve `'gone'`.
     */
    async resolvePortOwners(scope, port) {
      const state = this.#states.get(scope);
      if (!state) return { kind: "none" };
      const candidateIds = /* @__PURE__ */ new Set();
      for (const [key, ownerId] of state.portOwners) {
        if (routeKeyPort(key) === port) candidateIds.add(ownerId);
      }
      const live = [];
      for (const ownerId of candidateIds) {
        const client = await scope.clients.get(ownerId) ?? null;
        if (client) {
          live.push(client);
        } else {
          dropOwner(state, ownerId);
          resolveWaiters(state, ownerId, "gone");
        }
      }
      if (live.length === 0) return { kind: "none" };
      if (live.length === 1) return { kind: "unique", client: live[0] };
      return { kind: "multiple" };
    }
    subscribeReadiness(scope) {
      const state = createState();
      this.#states.set(scope, state);
      const handleMessage = (event) => {
        const ev = event;
        const data = ev.data;
        if (!data || typeof data !== "object" || typeof data.type !== "string") return;
        if (data.type !== SW_PREVIEW_READY && data.type !== SW_PREVIEW_GOODBYE) return;
        const source = ev.source;
        const sourceId = source && "id" in source ? source.id : null;
        if (!sourceId) return;
        if (source && "type" in source && source.type !== "worker") return;
        const frameOk = data.frameVersion === SW_FRAME_VERSION;
        const routingOk = data.routingVersion === SW_ROUTING_VERSION;
        if (!frameOk || !routingOk) {
          if (!state.warned.has(sourceId)) {
            state.warned.add(sourceId);
            const drifted = [];
            if (!frameOk) drifted.push("frame");
            if (!routingOk) drifted.push("routing");
            this.#logger.warn(
              `[rifty/service-worker] worker preview protocol mismatch from ${sourceId} (${drifted.join(
                "+"
              )}): got frame=${String(data.frameVersion)} routing=${String(
                data.routingVersion
              )}, want frame=${SW_FRAME_VERSION} routing=${SW_ROUTING_VERSION}`
            );
          }
          state.mismatched.add(sourceId);
          resolveWaiters(state, sourceId, "mismatch");
          return;
        }
        const ports = Array.isArray(data.ports) ? data.ports.filter((p) => Number.isInteger(p)) : [];
        const ownerToken = typeof data.ownerToken === "string" && data.ownerToken.length > 0 ? data.ownerToken : null;
        if (data.type === SW_PREVIEW_READY) {
          state.ready.add(sourceId);
          if (ownerToken && ports.length > 0) {
            const owned = state.ownerPorts.get(sourceId) ?? /* @__PURE__ */ new Set();
            for (const port of ports) {
              const key = routeKey(ownerToken, port);
              state.portOwners.set(key, sourceId);
              owned.add(key);
            }
            state.ownerPorts.set(sourceId, owned);
          }
          resolveWaiters(state, sourceId, "ready");
        } else {
          if (ownerToken && ports.length > 0) {
            dropPorts(state, sourceId, ownerToken, ports);
          } else {
            dropOwner(state, sourceId);
          }
          if (!state.ready.has(sourceId)) {
            resolveWaiters(state, sourceId, "gone");
          }
        }
      };
      scope.addEventListener("message", handleMessage);
      const readiness = {
        isReady: (id) => state.ready.has(id),
        isMismatched: (id) => state.mismatched.has(id),
        waitForReady(id, timeoutMs) {
          if (state.mismatched.has(id)) return Promise.resolve("mismatch");
          if (state.ready.has(id)) return Promise.resolve("ready");
          return new Promise((resolve) => {
            let timer = null;
            const waiter = {
              resolve(outcome) {
                if (timer !== null) clearTimeout(timer);
                resolve(outcome);
              }
            };
            const set = state.waiters.get(id) ?? /* @__PURE__ */ new Set();
            set.add(waiter);
            state.waiters.set(id, set);
            timer = setTimeout(() => {
              const s = state.waiters.get(id);
              if (s) {
                s.delete(waiter);
                if (s.size === 0) state.waiters.delete(id);
              }
              resolve("timeout");
            }, timeoutMs);
          });
        },
        nextRequestId: () => state.requestIdCounter++
      };
      return {
        readiness,
        teardown: () => {
          scope.removeEventListener("message", handleMessage);
          this.#states.delete(scope);
        }
      };
    }
  };

  // ../../packages/service-worker/src/owner-binding-port-aware.ts
  var PortAwareOwnerBinding = class {
    #window;
    #worker;
    #ownerKinds = /* @__PURE__ */ new Map();
    #signals = /* @__PURE__ */ new WeakMap();
    constructor(opts = {}) {
      this.#window = new FirstWindowOwnerBinding(opts.window);
      this.#worker = new WorkerOwnerBinding(opts.worker);
    }
    async resolveOwner(scope, request, clientId, port) {
      if (clientId === null) {
        const portOwners = await this.#worker.resolvePortOwners(scope, port);
        if (portOwners.kind === "multiple") return null;
        if (portOwners.kind === "unique") {
          this.#ownerKinds.set(portOwners.client.id, "worker");
          return portOwners.client;
        }
      }
      const resolvedWindow = await this.#window.resolveOwner(scope, request, clientId, port);
      const window = resolvedWindow && "type" in resolvedWindow && resolvedWindow.type !== "window" ? null : resolvedWindow;
      if (window) {
        this.#ownerKinds.set(window.id, "window");
        const ownerToken = this.#signals.get(scope)?.window.ownerToken?.(window.id);
        if (ownerToken) {
          const worker = await this.#worker.resolveOwner(scope, request, ownerToken, port);
          if (worker) {
            this.#ownerKinds.set(worker.id, "worker");
            return worker;
          }
        }
      }
      return window;
    }
    subscribeReadiness(scope) {
      const workerSub = this.#worker.subscribeReadiness(scope);
      const windowSub = this.#window.subscribeReadiness(scope);
      this.#signals.set(scope, { worker: workerSub.readiness, window: windowSub.readiness });
      const ownerKinds = this.#ownerKinds;
      let requestIdCounter = 1;
      const pick = (id) => {
        const kind = this.#ownerKinds.get(id);
        if (kind === "worker") return workerSub.readiness;
        if (kind === "window") return windowSub.readiness;
        return null;
      };
      const readiness = {
        isReady: (id) => {
          const signal = pick(id);
          return signal ? signal.isReady(id) : workerSub.readiness.isReady(id) || windowSub.readiness.isReady(id);
        },
        isMismatched: (id) => {
          const signal = pick(id);
          return signal ? signal.isMismatched(id) : workerSub.readiness.isMismatched(id) || windowSub.readiness.isMismatched(id);
        },
        ownerToken: (id) => workerSub.readiness.ownerToken?.(id) ?? windowSub.readiness.ownerToken?.(id),
        waitForReady(id, timeoutMs) {
          const signal = pick(id);
          if (signal) return signal.waitForReady(id, timeoutMs);
          if (workerSub.readiness.isMismatched(id) || windowSub.readiness.isMismatched(id)) {
            return Promise.resolve("mismatch");
          }
          if (workerSub.readiness.isReady(id) || windowSub.readiness.isReady(id)) {
            return Promise.resolve("ready");
          }
          return Promise.race([
            workerSub.readiness.waitForReady(id, timeoutMs),
            windowSub.readiness.waitForReady(id, timeoutMs)
          ]);
        },
        nextRequestId: () => requestIdCounter++
      };
      return {
        readiness,
        teardown: () => {
          workerSub.teardown();
          windowSub.teardown();
          this.#signals.delete(scope);
          ownerKinds.clear();
        }
      };
    }
  };

  // ../../packages/service-worker/src/preview-frames.ts
  var PREVIEW_OPENER_TIMEOUT_MS = 3e3;
  var LEFT_FOR_MS = 30 * 6e4;
  var STORE = "rifty-preview-frames";
  var RECORD = "/rifty-preview-frames.json";
  var PRUNE_ABOVE = 256;
  var KEEP_LEFT = 64;
  var COMMIT_GRACE_MS = 6e4;
  var isBackable = ({ left, at }) => left !== void 0 && Date.now() - at < LEFT_FOR_MS;
  var isNameless = (client) => !client.url || client.url.startsWith("about:");
  var PreviewFrames = class {
    #scope;
    #previewPrefix;
    #known = /* @__PURE__ */ new Map();
    /** What the SW's previous run knew: `clients` lists no page whose leaving started this one. */
    #before = /* @__PURE__ */ new Map();
    /** The page asked under a token: a child's claim names the token, never a port. */
    #asked = /* @__PURE__ */ new Map();
    #pruning = false;
    #saved = Promise.resolve();
    /** The SW's previous run served pages, or some live on, so the host's bridges are about to announce themselves. */
    restarted = false;
    /** Until the pages of the SW's previous run are known again. */
    restoring;
    constructor(scope, previewPrefix2) {
      this.#scope = scope;
      this.#previewPrefix = previewPrefix2;
      void this.restore();
    }
    /** Before any answer of this SW: as it starts, and as it takes the pages of the one before it over. */
    restore() {
      const restoring = this.#restore().finally(() => {
        if (this.restoring === restoring) this.restoring = void 0;
      });
      this.restoring = restoring;
      return restoring;
    }
    /** No page of a program is open: whoever asks is the host's. */
    get none() {
      if (this.restoring) return false;
      for (const { kind } of this.#known.values()) if (kind !== "host") return false;
      return true;
    }
    get(clientId) {
      return this.#known.get(clientId)?.kind;
    }
    set(clientId, kind, listens) {
      if (clientId === "") return;
      this.#known.set(clientId, { kind, at: Date.now(), listens });
      if (this.#known.size > PRUNE_ABOVE) void this.#prune();
    }
    /** ADR-0160: such a client owns no bridge. A promise while the SW's previous run is read back. */
    isPreviewDocument(clientId, url) {
      const kind = this.get(clientId);
      if (kind !== void 0 && kind !== "host" || this.#portAt(url) !== void 0) return true;
      return this.restoring?.then(() => this.isPreviewDocument(clientId, url)) ?? false;
    }
    /** Keeps the known pages for the SW's next run; the event waits for it, its answer does not. */
    save() {
      this.#saved = this.#saved.then(() => this.#save());
      return this.#saved;
    }
    async #save() {
      await this.restoring;
      try {
        const store = await this.#scope.caches.open(STORE);
        const pages = [...this.#known].filter(([, { kind }]) => kind !== "host");
        await store.put(RECORD, Response.json(pages));
      } catch (error) {
        console.warn("[rifty/service-worker] preview pages are not kept over a restart", error);
      }
    }
    async #restore() {
      let pages = /* @__PURE__ */ new Map();
      try {
        const record = await (await this.#scope.caches.open(STORE)).match(RECORD);
        if (record) pages = new Map(await record.json());
      } catch (error) {
        console.warn("[rifty/service-worker] preview pages of the last run are not known", error);
      }
      this.#before = pages;
      this.restarted ||= pages.size > 0;
      for (const [id, page] of pages) if (isBackable(page)) this.#known.set(id, page);
      const clients = await this.#scope.clients.matchAll({ type: "all", includeUncontrolled: true });
      for (const client of clients) {
        const page = pages.get(client.id);
        const frame = page?.kind ?? this.#frameOf(client);
        if (frame && frame !== "host") {
          this.restarted = true;
          if (typeof this.get(client.id) !== "object") this.set(client.id, frame, page?.listens);
        } else if (!isNameless(client)) this.set(client.id, "host");
      }
    }
    /** The frame of a request whose client the SW has not seen, or null: the host's. */
    async identify({ clientId, request }) {
      await this.restoring;
      const client = clientId === "" ? void 0 : await this.#scope.clients.get(clientId);
      let frame = client === void 0 ? null : this.#frameOf(client);
      const nameless = client !== void 0 && isNameless(client);
      const navigates = request.mode === "navigate";
      if (frame === null && (nameless || client === void 0 && navigates)) {
        const opener = await this.#ask({
          navigation: navigates ? {
            url: request.url,
            newWindow: request.destination === "document"
          } : null,
          nameless
        });
        const claimed = this.get(clientId);
        frame = claimed === void 0 || claimed === "host" ? opener : claimed;
        const returns = Reflect.get(request, "isHistoryNavigation") !== false;
        if (client === void 0 && returns && request.destination !== "document")
          frame ??= this.#leftAt(request.url);
      }
      if (this.get(clientId) === void 0) this.set(clientId, frame ?? "host");
      return frame;
    }
    onMessage = (event) => {
      const data = event.data ?? {};
      const source = event.source;
      if (!source?.id) return;
      const { type } = data;
      const entries = Array.isArray(data.entries) ? data.entries : [];
      if (type === PREVIEW_PAGE_LISTENS) {
        event.waitUntil(this.#arrives(source, entries));
      } else if (type === PREVIEW_PAGE_LEFT) {
        event.waitUntil(this.#leaves(source, entries));
      } else if (type === PREVIEW_CHILD_CLAIM && typeof data.token === "string") {
        const frame = this.#asked.get(data.token);
        if (frame && isNameless(source)) this.set(source.id, frame, false);
        event.ports[0]?.postMessage(null);
      }
    };
    #listens(client) {
      const frame = this.#frameOf(client);
      if (!frame || this.#known.get(client.id)?.listens) return;
      this.set(client.id, frame, true);
      void this.save();
    }
    /** From here on the page itself is asked: what left its frame before it is forgotten. */
    async #arrives(client, entries) {
      await this.restoring;
      const keys = new Set(entries.map(({ key }) => key));
      for (const [id, { left }] of this.#known)
        if (left?.some(({ key }) => keys.has(key))) this.#known.delete(id);
      this.#listens(client);
      await this.save();
    }
    async #leaves(client, left) {
      await this.restoring;
      const kind = this.#frameOf(client) ?? this.#before.get(client.id)?.kind;
      if (!kind) return;
      this.#known.delete(client.id);
      this.#known.set(client.id, { kind, at: Date.now(), listens: false, left });
      await this.save();
    }
    #leftAt(address) {
      const bare = address.split("#")[0];
      for (const page of [...this.#known.values()].reverse())
        if (page.kind !== "host" && isBackable(page) && page.left?.some(({ url }) => url === bare))
          return page.kind;
      return null;
    }
    #portAt(url) {
      if (!url?.startsWith(`${this.#scope.location?.origin}/`)) return void 0;
      return parsePreviewPath(new URL(url).pathname, this.#previewPrefix)?.port;
    }
    #frameOf(client) {
      const kind = this.get(client.id);
      if (kind !== void 0) return kind === "host" ? null : kind;
      const port = this.#portAt(client.url);
      return port === void 0 ? null : { port, copiedTopLevel: client.frameType === "top-level" };
    }
    /** The first page that says yes; null when all say no, or none has by the deadline. */
    async #ask(question) {
      const waiting = /* @__PURE__ */ new Set();
      const pages = [];
      for (const client of await this.#scope.clients.matchAll({ type: "window" })) {
        const frame = this.#frameOf(client);
        if (frame && this.#known.get(client.id)?.listens !== false) pages.push({ client, frame });
      }
      if (pages.length === 0) return null;
      const tokens = [];
      let timer;
      try {
        return await new Promise((resolve) => {
          timer = setTimeout(() => {
            console.warn(
              `[rifty/service-worker] ${waiting.size} preview page(s) did not answer in ${PREVIEW_OPENER_TIMEOUT_MS} ms; ${question.navigation?.url ?? "a request of an about: document"} goes to the host`
            );
            for (const { client, frame } of pages)
              if (waiting.has(client.id)) this.set(client.id, frame, false);
            void this.save();
            resolve(null);
          }, PREVIEW_OPENER_TIMEOUT_MS);
          for (const { client, frame } of pages) {
            const token = crypto.randomUUID();
            const { port1, port2 } = new MessageChannel();
            tokens.push(token);
            this.#asked.set(token, frame);
            waiting.add(client.id);
            port1.onmessage = ({ data }) => {
              port1.close();
              waiting.delete(client.id);
              this.#listens(client);
              if (data === true) resolve(frame);
              else if (waiting.size === 0) resolve(null);
            };
            client.postMessage({ type: PREVIEW_OPENER_ASK, token, ...question }, [port2]);
          }
        });
      } finally {
        clearTimeout(timer);
        for (const token of tokens) this.#asked.delete(token);
      }
    }
    async #prune() {
      if (this.#pruning) return;
      this.#pruning = true;
      try {
        const live = new Set((await this.#scope.clients.matchAll({ type: "all" })).map((c) => c.id));
        const left = [...this.#known].filter(([, page]) => isBackable(page));
        for (const [id] of left.slice(-KEEP_LEFT)) live.add(id);
        const before = Date.now() - COMMIT_GRACE_MS;
        for (const [id, { at }] of this.#known)
          if (at < before && !live.has(id)) this.#known.delete(id);
      } finally {
        this.#pruning = false;
      }
    }
  };

  // ../../packages/service-worker/src/route-preview.ts
  function previewErrorResponse(body, status, transportErrorToken2) {
    const headers = new Headers();
    headers.set("Cross-Origin-Resource-Policy", "cross-origin");
    headers.set("Cross-Origin-Embedder-Policy", "credentialless");
    headers.set(PREVIEW_TRANSPORT_ERROR_HEADER, transportErrorToken2);
    return new Response(body, { status, headers });
  }
  function forEventSource(request, answer, token) {
    if (request.headers.get("accept") !== "text/event-stream" || request.cache !== "no-store")
      return answer;
    if (answer.headers.get(PREVIEW_TRANSPORT_ERROR_HEADER) === token) return Response.error();
    const type = answer.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    const reader = type === "text/event-stream" ? answer.body?.getReader() : void 0;
    if (reader === void 0) return answer;
    const body = new ReadableStream({
      async pull(controller) {
        const { done, value } = await reader.read().catch(() => ({ done: true, value: void 0 }));
        if (done || value === void 0) controller.close();
        else controller.enqueue(value);
      },
      cancel: (reason) => reader.cancel(reason)
    });
    return new Response(body, answer);
  }
  async function routePreview(scope, request, match, readiness, timeoutMs, clientId, binding, transportErrorToken2) {
    const client = await binding.resolveOwner(scope, request, clientId, match.port);
    if (!client) {
      return previewErrorResponse(
        `No client to serve preview port ${match.port}`,
        503,
        transportErrorToken2
      );
    }
    if (readiness.isMismatched(client.id)) {
      return previewErrorResponse("protocol version mismatch", 503, transportErrorToken2);
    }
    const outcome = await readiness.waitForReady(client.id, timeoutMs);
    if (outcome === "mismatch") {
      return previewErrorResponse("protocol version mismatch", 503, transportErrorToken2);
    }
    if (outcome === "gone") {
      return previewErrorResponse(
        `preview owner ${client.id} departed before handshake`,
        503,
        transportErrorToken2
      );
    }
    if (outcome === "timeout") {
      if (readiness.isMismatched(client.id)) {
        return previewErrorResponse("protocol version mismatch", 503, transportErrorToken2);
      }
      return previewErrorResponse(
        `preview-bridge not ready within ${timeoutMs}ms`,
        503,
        transportErrorToken2
      );
    }
    const channel = new MessageChannel();
    const bodyBytes = request.method === "GET" || request.method === "HEAD" ? null : new Uint8Array(await request.arrayBuffer());
    const requestId = readiness.nextRequestId();
    const headers = Object.fromEntries(request.headers);
    if (bodyBytes && !("content-length" in headers) && !("transfer-encoding" in headers)) {
      headers["content-length"] = String(bodyBytes.byteLength);
    }
    const serialised = {
      port: match.port,
      url: `${synthesizePreviewUrl(match.path, match.port)}${new URL(request.url).search}`,
      method: request.method,
      headers,
      body: bodyBytes
    };
    return new Promise((resolve) => {
      channel.port1.onmessage = (e) => {
        const data = e.data;
        if ("error" in data) {
          const err = data.error;
          if (typeof err === "object" && err.kind === SW_ERROR_PROTOCOL_VERSION_MISMATCH) {
            console.error("[rifty/service-worker] preview reply protocol mismatch", {
              expected: err.expected,
              got: err.got
            });
            resolve(previewErrorResponse(err.message, 503, transportErrorToken2));
            return;
          }
          resolve(
            previewErrorResponse(
              typeof err === "string" ? err : err.message,
              502,
              transportErrorToken2
            )
          );
          return;
        }
        const headers2 = new Headers(data.headers);
        if (data.transportError !== void 0) {
          headers2.set(PREVIEW_TRANSPORT_ERROR_HEADER, transportErrorToken2);
        }
        if (!headers2.has("Cross-Origin-Resource-Policy")) {
          headers2.set("Cross-Origin-Resource-Policy", "cross-origin");
        }
        if (!headers2.has("Cross-Origin-Embedder-Policy")) {
          headers2.set("Cross-Origin-Embedder-Policy", "credentialless");
        }
        let body = null;
        const raw = data.body;
        if (raw instanceof ReadableStream) {
          body = raw;
        } else if (raw instanceof Uint8Array) {
          const copy = new ArrayBuffer(raw.byteLength);
          new Uint8Array(copy).set(raw);
          body = copy;
        } else if (raw != null) {
          body = raw;
        }
        resolve(new Response(body, { status: data.status, statusText: data.statusText, headers: headers2 }));
      };
      client.postMessage(
        {
          type: SW_PREVIEW_REQUEST,
          requestId,
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          request: serialised
        },
        [channel.port2]
      );
    });
  }

  // ../../packages/service-worker/src/preview-bridge.ts
  var PREVIEW_READY_HEARTBEAT_MS = 1e3;
  function matchPreviewUrl(pathname, previewPrefix2) {
    const parsed = parsePreviewPath(pathname, previewPrefix2);
    if (!parsed) return null;
    return { port: parsed.port, path: parsed.rest };
  }
  function isPreviewFrameRequest(request) {
    return request.mode === "navigate" || request.destination !== "";
  }
  function isTopLevelPreviewNavigation(request) {
    return request.mode === "navigate" && request.destination === "document";
  }
  function matchPreviewReferrer(request, origin, previewPrefix2) {
    if (!request.referrer) return null;
    const referrer = new URL(request.referrer);
    if (referrer.origin !== origin) return null;
    return matchPreviewUrl(referrer.pathname, previewPrefix2);
  }
  function markPreviewAddress(response) {
    response.headers.append("server-timing", PREVIEW_ADDRESS_TIMING);
    return response;
  }
  function getScopeOrigin(scope, requestUrl) {
    const locationOrigin = scope.location?.origin;
    if (locationOrigin) return locationOrigin;
    const registrationScope = scope.registration?.scope;
    if (registrationScope) return new URL(registrationScope).origin;
    return requestUrl.origin;
  }
  var DEFAULT_READY_TIMEOUT_MS = 3e3;
  function createPreviewInterceptor(scope, hooks = {}) {
    const previewPrefix2 = normalizePreviewPrefix(
      hooks.previewPrefix === void 0 ? DEFAULT_PREVIEW_PREFIX : hooks.previewPrefix
    );
    const transportErrorToken2 = hooks.transportErrorToken ?? createTransportErrorToken();
    const timeoutMs = hooks.timeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    const frames = new PreviewFrames(scope, previewPrefix2);
    const settledAt = Date.now() + 2 * PREVIEW_READY_HEARTBEAT_MS;
    const binding = hooks.binding ?? new PortAwareOwnerBinding({
      window: {
        ...hooks.resolver !== void 0 ? { resolver: hooks.resolver } : {},
        isUntrustedSource: (id, url) => frames.isPreviewDocument(id, url),
        isSettling: () => frames.restarted && Date.now() < settledAt
      }
    });
    const subscription = binding.subscribeReadiness(scope);
    const fetchHandler = (event) => {
      const { clientId, request } = event;
      const resultingClientId = event.resultingClientId || "";
      const url = new URL(request.url);
      const scopeOrigin = getScopeOrigin(scope, url);
      if (url.origin !== scopeOrigin) return;
      const navigates = request.mode === "navigate";
      const route = (match, ownerClientId) => {
        const answer = () => routePreview(
          scope,
          request,
          match,
          subscription.readiness,
          timeoutMs,
          ownerClientId(),
          binding,
          transportErrorToken2
        ).then((response) => forEventSource(request, response, transportErrorToken2));
        return frames.restoring?.then(answer) ?? answer();
      };
      const known = frames.get(clientId) ?? frames.get(resultingClientId);
      const knownFrame = known === "host" ? void 0 : known;
      const direct = matchPreviewUrl(url.pathname, previewPrefix2);
      if (direct) {
        const frameClientId = resultingClientId || clientId;
        if (navigates) {
          const copiedTopLevel = isTopLevelPreviewNavigation(request);
          frames.set(frameClientId, { port: direct.port, copiedTopLevel }, false);
          event.waitUntil(frames.save());
        }
        const answer = route(direct, () => {
          const frame = frames.get(navigates ? frameClientId : clientId);
          if (typeof frame === "object") return frame.copiedTopLevel ? null : "";
          return isPreviewFrameRequest(request) ? null : frameClientId || null;
        });
        const takesOff = navigates && request.destination !== "document" && scope.registration?.scope === `${scopeOrigin}/`;
        event.respondWith(takesOff ? answer.then(markPreviewAddress) : answer);
        return;
      }
      const serve = (frame) => {
        if (resultingClientId !== "") {
          frames.set(resultingClientId, frame, false);
          event.waitUntil(frames.save());
        }
        return route(
          { port: frame.port, path: url.pathname },
          () => frame.copiedTopLevel ? null : ""
        );
      };
      if (known === "host") {
        frames.set(resultingClientId, "host");
        return;
      }
      const referrerPort = matchPreviewReferrer(request, scopeOrigin, previewPrefix2)?.port;
      if (knownFrame || referrerPort !== void 0) {
        const frame = knownFrame ?? { port: referrerPort, copiedTopLevel: false };
        if (!knownFrame) frames.set(clientId, frame);
        event.respondWith(serve(frame));
        return;
      }
      const fromElsewhere = request.referrer !== "" && !request.referrer.startsWith(`${scopeOrigin}/`);
      if (frames.none || !clientId && (!navigates || fromElsewhere)) {
        frames.set(clientId, "host");
        frames.set(resultingClientId, "host");
        return;
      }
      event.respondWith(
        frames.identify(event).then((frame) => {
          if (frame) return serve(frame);
          frames.set(resultingClientId, "host");
          return fetch(request);
        })
      );
    };
    scope.addEventListener("message", frames.onMessage);
    scope.addEventListener("fetch", fetchHandler);
    const activate = (event) => event.waitUntil(frames.restore());
    scope.addEventListener("activate", activate);
    return {
      teardown() {
        scope.removeEventListener("activate", activate);
        scope.removeEventListener("fetch", fetchHandler);
        scope.removeEventListener("message", frames.onMessage);
        subscription.teardown();
      },
      isPreviewDocumentClient: (clientId, url) => frames.isPreviewDocument(clientId, url)
    };
  }

  // ../../packages/service-worker/src/preview-configuration.ts
  var PREVIEW_PREFIX_QUERY = "__rifty_preview_prefix";
  function configuredPrefixFields(url) {
    return new URL(url).search.slice(1).split("&").filter((field) => {
      const key = field.split("=", 1)[0];
      try {
        return decodeURIComponent(key.replace(/\+/g, " ")) === PREVIEW_PREFIX_QUERY;
      } catch {
        return false;
      }
    });
  }
  function previewPrefixFromServiceWorkerUrl(url) {
    const fields = configuredPrefixFields(url);
    if (fields.length === 0) return DEFAULT_PREVIEW_PREFIX;
    if (fields.length !== 1) throw new TypeError(`Duplicate ${PREVIEW_PREFIX_QUERY}`);
    const field = fields[0];
    const equals = field.indexOf("=");
    const value = equals === -1 ? "" : field.slice(equals + 1);
    let decoded;
    try {
      decoded = decodeURIComponent(value.replace(/\+/g, " "));
    } catch {
      throw new TypeError(`Malformed ${PREVIEW_PREFIX_QUERY}`);
    }
    return normalizePreviewPrefix(decoded);
  }

  // ../../packages/service-worker/src/control-ping.ts
  function createControlPingHandler(warn = (message) => console.warn(message), previewPrefix2, transportErrorToken2, isUntrustedClient) {
    const mismatchWarned = /* @__PURE__ */ new Set();
    return (event) => {
      const data = event.data;
      if (!data || typeof data !== "object" || data.type !== SW_PING) return;
      const source = event.source;
      const clientId = source && "id" in source && typeof source.id === "string" ? source.id : "<unknown>";
      const frameOk = data.frameVersion === SW_FRAME_VERSION;
      const routingOk = data.routingVersion === SW_ROUTING_VERSION;
      if (!frameOk || !routingOk) {
        if (!mismatchWarned.has(clientId)) {
          mismatchWarned.add(clientId);
          const drifted = [];
          if (!frameOk) drifted.push("frame");
          if (!routingOk) drifted.push("routing");
          warn(
            `[rifty/service-worker] ping protocol version mismatch from ${clientId} (${drifted.join(
              "+"
            )}): got frame=${String(data.frameVersion)} routing=${String(
              data.routingVersion
            )}, want frame=${SW_FRAME_VERSION} routing=${SW_ROUTING_VERSION}`
          );
        }
        return;
      }
      const pong = (untrusted2) => {
        const frame = {
          type: SW_PONG,
          frameVersion: SW_FRAME_VERSION,
          routingVersion: SW_ROUTING_VERSION,
          from: "service-worker",
          ...previewPrefix2 === void 0 ? {} : { previewPrefix: previewPrefix2 },
          ...transportErrorToken2 === void 0 || untrusted2 ? {} : { transportErrorToken: transportErrorToken2 }
        };
        const replyPort = event.ports[0];
        if (replyPort === void 0) {
          source?.postMessage(frame);
          return;
        }
        try {
          replyPort.postMessage(frame);
        } finally {
          replyPort.close();
        }
      };
      const untrusted = source && "id" in source && typeof source.id === "string" ? isUntrustedClient?.(source.id, "url" in source ? source.url : void 0) : false;
      if (untrusted instanceof Promise) event.waitUntil(untrusted.then(pong));
      else pong(untrusted);
    };
  }

  // ../../packages/service-worker/src/sw-lifecycle.ts
  function installServiceWorkerLifecycle(scope, preview2) {
    scope.addEventListener("install", (event) => {
      event.waitUntil(scope.skipWaiting());
    });
    scope.addEventListener("activate", (event) => {
      event.waitUntil(scope.clients.claim());
    });
    scope.addEventListener(
      "message",
      createControlPingHandler(
        void 0,
        preview2?.previewPrefix,
        preview2?.transportErrorToken,
        preview2?.isPreviewDocumentClient
      )
    );
    scope.addEventListener("message", (event) => {
      const { type, frameVersion, routingVersion } = event.data ?? {};
      if (type !== SW_CLAIM) return;
      if (frameVersion !== SW_FRAME_VERSION || routingVersion !== SW_ROUTING_VERSION) return;
      event.waitUntil(scope.clients.claim());
    });
  }

  // ../../packages/service-worker/src/sync-fs-bridge.ts
  var OPEN = "rifty-sync-fs-open/v1";
  var REQUEST = "rifty-sync-fs-request/v1";
  var PATH = "__rifty_sync_fs/";
  var SYNC_FS_TIMEOUT_MS = 3e4;
  var ANSWERED_BY = { "Rifty-Sync-Fs": "v1" };
  function installSyncFsInterceptor(scope, parts) {
    const prefix = new URL(PATH, scope.registration.scope).pathname;
    scope.addEventListener("message", (event) => {
      if (event.data?.type !== OPEN || typeof event.data.token !== "string") return;
      const source = event.source;
      const reply = event.ports[0];
      if (reply === void 0 || source === null || !("id" in source)) return;
      const endpoint = new URL(`${PATH}${source.id}/${event.data.token}`, scope.registration.scope);
      endpoint.searchParams.set("answers", "marked");
      reply.postMessage(
        parts === void 0 ? { endpoint: endpoint.href } : { endpoint: endpoint.href, parts }
      );
      reply.close();
    });
    scope.addEventListener("fetch", (event) => {
      const url = new URL(event.request.url);
      if (!url.pathname.startsWith(prefix)) return;
      event.respondWith(
        (async () => {
          const [clientId, token, extra] = url.pathname.slice(prefix.length).split("/");
          if (!clientId || !token || extra !== void 0 || event.request.method !== "POST")
            return new Response("invalid child filesystem route", {
              status: 400,
              headers: ANSWERED_BY
            });
          const client = await scope.clients.get(clientId);
          if (!client || client.type !== "window")
            return new Response("child filesystem owner is unavailable", {
              status: 503,
              headers: ANSWERED_BY
            });
          const bytes = new Uint8Array(await event.request.arrayBuffer());
          const channel = new MessageChannel();
          return await new Promise((resolve) => {
            const settle = (response) => {
              clearTimeout(timer);
              channel.port1.close();
              resolve(response);
            };
            const timer = setTimeout(
              () => settle(
                new Response("child filesystem owner did not reply; mutation outcome unknown", {
                  status: 504,
                  headers: ANSWERED_BY
                })
              ),
              SYNC_FS_TIMEOUT_MS
            );
            channel.port1.onmessage = (reply) => {
              settle(
                reply.data instanceof Uint8Array ? new Response(reply.data, {
                  headers: { ...ANSWERED_BY, "Content-Type": "application/octet-stream" }
                }) : new Response(String(reply.data?.error ?? "invalid owner reply"), {
                  status: 502,
                  headers: ANSWERED_BY
                })
              );
            };
            client.postMessage(
              { type: REQUEST, token, bytes, caller: url.searchParams.get("caller") ?? "" },
              [channel.port2]
            );
          });
        })()
      );
    });
  }

  // ../../packages/service-worker/src/sw.ts
  var previewPrefix = previewPrefixFromServiceWorkerUrl(self.location.href);
  var transportErrorToken = createTransportErrorToken();
  installSyncFsInterceptor(self, ["sync-fs", "preview"]);
  var preview = createPreviewInterceptor(self, { previewPrefix, transportErrorToken });
  installServiceWorkerLifecycle(self, {
    previewPrefix,
    transportErrorToken,
    isPreviewDocumentClient: preview.isPreviewDocumentClient
  });
})();
