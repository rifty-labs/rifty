---
area: runtime-js
status: draft
title: "A name a `node:*` module lacks reads `undefined`, and a named import of it links: neither a value nor a refusal"
created: 2026-12-27
why: "the program goes on with `undefined` and fails elsewhere, or takes another branch: Vitest 3 died in tinypool with `Right-hand side of 'instanceof' is not an object`, because `import { MessagePort } from 'node:worker_threads'` was `undefined` and nothing said so"
sources: [docs/adr/runtime-js/0443-named-loud-builtin-members-for-linked-unsuppliable-edges.md, docs/public/compat/modules.md]
code: [packages/runtime-js/src/builtins/loud-members.ts, packages/runtime-js/src/module-loader/cjs-interop-authority.ts, packages/io/src/generated/node-builtin-exports.ts]
---

## Context

Two cases (manager's split, 2026-12-27):

1. Node has no such name either. Node: `SyntaxError: The requested module 'node:worker_threads' does
   not provide an export named 'nope'` before the program runs. rifty: the import is `undefined`.
2. Node has it, rifty does not. The import links and must go on linking (a package that never uses
   the name works); its use must be `NotImplementedError('<module>.<name>')`, as `loud-members.ts`
   does for the few it lists.

Measured on the COI Workbench, `main` 448283f794 with this item's PR: every
`Object.getOwnPropertyNames(require(id))` of Node 24.16.0 (`_*`, `node:test`, `node:sea` left out) read
off rifty's module. 252 names of 25 modules read `undefined` where Node has a value; `trace_events`
is `Cannot find module`. Stand-ins of `loudProxy` modules (`cluster`, `repl`, …) are not in the count: they
refuse at use. `worker_threads.workerData` is `null` in Node's main thread.

| Module | Count | Names |
|---|---|---|
| `assert` | 2 | CallTracker Assert |
| `assert/strict` | 4 | prototype CallTracker Assert strict |
| `async_hooks` | 3 | triggerAsyncId executionAsyncResource asyncWrapProviders |
| `child_process` | 1 | _forkChild |
| `console` | 11 | _stdoutErrorHandler _stderrErrorHandler _ignoreErrors _times profile profileEnd timeStamp context createTask _stdout _stderr |
| `constants` | 2 | EBADMSG ENOSTR |
| `crypto` | 18 | argon2 argon2Sync checkPrime checkPrimeSync generatePrime generatePrimeSync randomUUIDv7 setEngine setFips encapsulate decapsulate Certificate X509Certificate secureHeapUsed fips prng pseudoRandomBytes rng |
| `dns` | 45 | lookupService Resolver getDefaultResultOrder setDefaultResultOrder setServers ADDRCONFIG ALL V4MAPPED NODATA FORMERR SERVFAIL NOTFOUND NOTIMP REFUSED BADQUERY BADNAME BADFAMILY BADRESP CONNREFUSED TIMEOUT EOF FILE NOMEM DESTRUCTION BADSTR BADFLAGS NONAME BADHINTS NOTINITIALIZED LOADIPHLPAPI ADDRGETNETWORKPARAMS CANCELLED getServers resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt reverse |
| `dns/promises` | 42 | lookupService Resolver getDefaultResultOrder setDefaultResultOrder setServers NODATA FORMERR SERVFAIL NOTFOUND NOTIMP REFUSED BADQUERY BADNAME BADFAMILY BADRESP CONNREFUSED TIMEOUT EOF FILE NOMEM DESTRUCTION BADSTR BADFLAGS NONAME BADHINTS NOTINITIALIZED LOADIPHLPAPI ADDRGETNETWORKPARAMS CANCELLED getServers resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt reverse |
| `http` | 4 | _connectionListener ClientRequest setMaxIdleHTTPParsers setGlobalProxyFromEnv |
| `module` | 9 | _stat _pathCache globalPaths _debug _readPackage _findPath _resolveLookupPaths _initPaths findPackageJSON |
| `net` | 5 | _createServerHandle _normalizeArgs BlockList SocketAddress Stream |
| `node:sqlite` | 4 | StatementSync Session constants backup |
| `path` | 1 | _makeLong |
| `path/posix` | 3 | win32 posix _makeLong |
| `perf_hooks` | 2 | eventLoopUtilization timerify |
| `process` | 35 | _rawDebug moduleLoadList binding _linkedBinding config dlopen _getActiveRequests _getActiveHandles getActiveResourcesInfo _kill threadCpuUsage resourceUsage constrainedMemory availableMemory execve ref unref finalization openStdin _fatalException _tickCallback _debugProcess _debugEnd _startProfilerIdleNotifier _stopProfilerIdleNotifier abort initgroups setgroups setegid seteuid setgid setuid debugPort _preload_modules report |
| `stream/consumers` | 1 | bytes |
| `tls` | 14 | CLIENT_RENEG_LIMIT CLIENT_RENEG_WINDOW DEFAULT_CIPHERS DEFAULT_ECDH_CURVE DEFAULT_MIN_VERSION DEFAULT_MAX_VERSION getCiphers rootCertificates getCACertificates setDefaultCACertificates convertALPNProtocols checkServerIdentity createSecureContext SecureContext |
| `url` | 1 | fileURLToPathBuffer |
| `util` | 16 | _errnoException _exceptionWithHostPort _extend convertProcessSignalToExitCode getCallSites getSystemErrorMap getSystemErrorName getSystemErrorMessage isArray toUSVString transferableAbortSignal transferableAbortController MIMEType MIMEParams diff setTraceSigInt |
| `util/types` | 2 | isExternal isFloat16Array |
| `v8` | 15 | cachedDataVersionTag getHeapSnapshot getHeapCodeStatistics getCppHeapStatistics setFlagsFromString takeCoverage stopCoverage writeHeapSnapshot promiseHooks queryObjects startupSnapshot setHeapSnapshotNearHeapLimit GCProfiler isStringOneByteRepresentation startCpuProfile |
| `vm` | 2 | createScript measureMemory |
| `worker_threads` | 10 | isInternalThread moveMessagePortToContext resourceLimits postMessageToThread threadName SHARE_ENV workerData setEnvironmentData getEnvironmentData locks |

## Question

- A refusal at the read or at the use? A property read is how packages detect a feature
  (`if (crypto.setFips)`), so a stand-in changes their branch: `typeof` says `function`. Constants
  (`dns.NODATA`) and data (`module.globalPaths`) have real values and need no refusal.
- Case 1 at link time: does any installed package import a name Node lacks and work today?

## Next

Owner runtime-js. The generated `node-builtin-exports.ts` holds Node's names: a check of each
builtin against it, red on a name with neither a value nor a refusal, and the list above shrinks.
