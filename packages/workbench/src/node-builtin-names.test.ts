// ADR-0623: a named import of a name Node v24.16.0 exports links in every builtin rifty ships. The
// Node side is the generated list (`check:node-builtin-exports-drift` holds it to live Node); the
// rifty side every module the full composition registers (runtime-js's groups, net, sqlite).
// `process`: Node's keys of one fixed launch (an ESM program, empty env, no IPC).
// `GAPS`: the names a shipped module still lacks, each module with what retires its row. Exact, so
// it only shrinks: a name gained leaves the list, a name lost (or a Node bump's new one) reds here.
import { listBuiltins, loadBuiltin, registerBuiltins } from '@riftydev/io';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
// Its public entry registers every runtime-js group.
import '@riftydev/runtime-js';
import * as node from '@riftydev/io/node-builtin-exports';
import { expect, it } from 'vitest';

registerBuiltins([netBuiltins, sqliteBuiltins]);

/** Kill = the row's end: each name real, or a named throw (`withNodeNames`) where rifty cannot. */
const GAPS: Record<string, { readonly names: string; readonly kill: string }> = {
  assert: {
    names: 'CallTracker Assert',
    kill: "Node's `Assert` class and deprecated `CallTracker`",
  },
  'assert/strict': {
    names: 'CallTracker Assert strict',
    kill: "as `assert`, plus `strict` = the module itself, as Node's",
  },
  async_hooks: {
    names: 'triggerAsyncId executionAsyncResource asyncWrapProviders',
    kill: 'async_hooks beside the sync-scope AsyncLocalStorage: its ids and resource',
  },
  child_process: {
    names: '_forkChild',
    kill: "Node's internal `_forkChild` judged (real or loud)",
  },
  cluster: {
    names:
      '_events _eventsCount _maxListeners isWorker isMaster isPrimary Worker workers settings SCHED_NONE SCHED_RR schedulingPolicy setupPrimary setupMaster fork disconnect',
    kill: "the loud Proxy (no keys, so no named import links) becomes an object with Node's keys",
  },
  console: {
    names: 'profile profileEnd timeStamp context createTask',
    kill: "inspector-only console methods: Node's no-op without an inspector, or loud",
  },
  constants: {
    names: 'EBADMSG ENOSTR SIGIOT SIGSTKFLT SIGPOLL',
    kill: "Node's linux values for the five constants",
  },
  crypto: {
    names:
      'pbkdf2 pbkdf2Sync generateKeyPair generateKeyPairSync privateDecrypt privateEncrypt publicDecrypt publicEncrypt',
    kill: 'each real: node-forge and public-encrypt detect them by presence and fall back to JS that runs, so never loud',
  },
  dns: {
    names:
      'lookupService Resolver getDefaultResultOrder setDefaultResultOrder setServers ADDRCONFIG ALL V4MAPPED NODATA FORMERR SERVFAIL NOTFOUND NOTIMP REFUSED BADQUERY BADNAME BADFAMILY BADRESP CONNREFUSED TIMEOUT EOF FILE NOMEM DESTRUCTION BADSTR BADFLAGS NONAME BADHINTS NOTINITIALIZED LOADIPHLPAPI ADDRGETNETWORKPARAMS CANCELLED getServers resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt reverse',
    kill: "Node's constant values; resolver functions and `Resolver` loud",
  },
  'dns/promises': {
    names:
      'lookupService Resolver getDefaultResultOrder setDefaultResultOrder setServers NODATA FORMERR SERVFAIL NOTFOUND NOTIMP REFUSED BADQUERY BADNAME BADFAMILY BADRESP CONNREFUSED TIMEOUT EOF FILE NOMEM DESTRUCTION BADSTR BADFLAGS NONAME BADHINTS NOTINITIALIZED LOADIPHLPAPI ADDRGETNETWORKPARAMS CANCELLED getServers resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt reverse',
    kill: 'as `dns`',
  },
  http: {
    names:
      '_connectionListener ClientRequest OutgoingMessage validateHeaderName validateHeaderValue setMaxIdleHTTPParsers setGlobalProxyFromEnv WebSocket CloseEvent MessageEvent',
    kill: "http's own classes and validators exported; `WebSocket`/events = the globals",
  },
  https: { names: 'Server', kill: 'an https server, or `Server` loud' },
  inspector: {
    names: 'open close url waitForDebugger console Session Network NetworkResources DOMStorage',
    kill: 'as `cluster`',
  },
  module: {
    names:
      '_cache _pathCache _extensions globalPaths _debug _findPath _nodeModulePaths _resolveLookupPaths _load _resolveFilename _initPaths _preloadModules runMain findPackageJSON stripTypeScriptTypes findSourceMap SourceMap getSourceMapsSupport setSourceMapsSupport',
    kill: "the loader's real `Module` internals (require hooks detect them by presence: never loud)",
  },
  net: {
    names:
      '_createServerHandle _normalizeArgs BlockList SocketAddress Stream getDefaultAutoSelectFamily setDefaultAutoSelectFamily getDefaultAutoSelectFamilyAttemptTimeout setDefaultAutoSelectFamilyAttemptTimeout',
    kill: '`Stream` = `Socket` as Node; the rest real or loud',
  },
  path: { names: 'matchesGlob _makeLong', kill: "Node's `matchesGlob` and identity `_makeLong`" },
  'path/posix': {
    names: 'matchesGlob win32 posix _makeLong',
    kill: 'as `path`, plus `posix`/`win32` on the posix object',
  },
  perf_hooks: {
    names: 'eventLoopUtilization timerify createHistogram',
    kill: 'event-loop and histogram measures real or loud',
  },
  process: {
    names:
      '_rawDebug moduleLoadList binding _linkedBinding domain config dlopen _getActiveRequests _getActiveHandles getActiveResourcesInfo _kill loadEnvFile cpuUsage threadCpuUsage resourceUsage constrainedMemory availableMemory execve ref unref finalization openStdin allowedNodeEnvironmentFlags _fatalException setUncaughtExceptionCaptureCallback hasUncaughtExceptionCaptureCallback _tickCallback sourceMapsEnabled setSourceMapsEnabled getBuiltinModule _debugProcess _debugEnd _startProfilerIdleNotifier _stopProfilerIdleNotifier abort initgroups setgroups setegid seteuid setgid setuid debugPort _preload_modules report',
    kill: "process beside its present subset: each real or loud (data and accessors, `report`, `config`, `finalization`: real); Node's list read from a fixed launch (generator)",
  },
  punycode: { names: 'version ucs2 decode encode toASCII toUnicode', kill: 'as `cluster`' },
  repl: {
    names: 'start writer REPLServer REPL_MODE_SLOPPY REPL_MODE_STRICT Recoverable isValidSyntax',
    kill: 'as `cluster`',
  },
  sqlite: {
    names: 'StatementSync Session constants backup',
    kill: "node:sqlite's other exports beside DatabaseSync",
  },
  'stream/consumers': { names: 'bytes', kill: "Node's `bytes` consumer" },
  sys: {
    names:
      '_errnoException _exceptionWithHostPort _extend callbackify convertProcessSignalToExitCode debug debuglog deprecate format styleText formatWithOptions getCallSites getSystemErrorMap getSystemErrorName getSystemErrorMessage inherits inspect isArray isDeepStrictEqual promisify stripVTControlCharacters toUSVString transferableAbortSignal transferableAbortController aborted types parseEnv parseArgs TextDecoder TextEncoder MIMEType MIMEParams diff setTraceSigInt',
    kill: '`sys` = `util`, as Node',
  },
  timers: { names: 'promises', kill: '`timers.promises` = `timers/promises`, as Node' },
  tls: {
    names:
      'CLIENT_RENEG_LIMIT CLIENT_RENEG_WINDOW DEFAULT_CIPHERS DEFAULT_ECDH_CURVE DEFAULT_MIN_VERSION DEFAULT_MAX_VERSION getCiphers rootCertificates getCACertificates setDefaultCACertificates convertALPNProtocols checkServerIdentity createSecureContext SecureContext',
    kill: "Node's constant values; TLS functions loud",
  },
  url: { names: 'URLPattern fileURLToPathBuffer', kill: 'both real' },
  util: {
    names:
      '_errnoException _exceptionWithHostPort _extend convertProcessSignalToExitCode getCallSites getSystemErrorMap getSystemErrorName getSystemErrorMessage isArray toUSVString transferableAbortSignal transferableAbortController parseArgs MIMEType MIMEParams diff setTraceSigInt',
    kill: 'util beside its present subset, each real or loud',
  },
  'util/types': {
    names: 'isExternal isModuleNamespaceObject isFloat16Array isKeyObject isCryptoKey',
    kill: 'the five predicates real',
  },
  v8: {
    names:
      'cachedDataVersionTag getHeapSnapshot getHeapSpaceStatistics getHeapCodeStatistics getCppHeapStatistics setFlagsFromString Serializer Deserializer DefaultSerializer DefaultDeserializer takeCoverage stopCoverage writeHeapSnapshot promiseHooks queryObjects startupSnapshot setHeapSnapshotNearHeapLimit GCProfiler isStringOneByteRepresentation startCpuProfile',
    kill: 'v8 beside heap statistics and serialize: real or loud',
  },
  vm: { names: 'createScript measureMemory', kill: '`createScript` real; `measureMemory` loud' },
  worker_threads: {
    names:
      'isInternalThread MessagePort moveMessagePortToContext receiveMessageOnPort resourceLimits postMessageToThread threadName SHARE_ENV BroadcastChannel setEnvironmentData getEnvironmentData locks',
    kill: 'values Node has (`MessagePort`, `BroadcastChannel`, `isInternalThread`, `threadName`) given; the rest real or loud',
  },
};

const nodeNames = (module: string): string[] | undefined => {
  const row = (node as Record<string, string>)[
    `${module.replace(/[_/](\w)/g, (_, c: string) => c.toUpperCase())}Exports`
  ];
  return row === undefined ? undefined : row ? row.split(' ') : [];
};

it("every shipped builtin links Node's names, bar the listed gaps", () => {
  const lacking: Record<string, string> = {};
  for (const module of listBuiltins()) {
    const names = nodeNames(module);
    expect(names, `node:${module} has no generated row`).toBeDefined();
    const keys = Object.keys(loadBuiltin(module) ?? {});
    const missing = (names ?? []).filter((name) => !keys.includes(name));
    if (missing.length > 0) lacking[module] = missing.join(' ');
  }
  expect(lacking).toEqual(
    Object.fromEntries(Object.entries(GAPS).map(([module, { names }]) => [module, names])),
  );
  for (const module of Object.keys(GAPS)) expect(listBuiltins(), module).toContain(module);
});
