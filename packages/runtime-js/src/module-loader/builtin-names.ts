import { primordials } from '@riftydev/io';

/**
 * The names an import of a builtin links (ADR-0623): the keys its object has when a program first
 * loads it, as Node takes them, and those of Node's that rifty's object lacks.
 */

// A guest may replace the intrinsics before an import reads the names.
const { ObjectKeys, SafeMap, SafeWeakMap } = primordials;

/** Names of Node 24.16.0 the object lacks in some host: the page, a same-realm child, the isolate. */
export const LACKED = new SafeMap<string, readonly string[]>(
  Object.entries({
    async_hooks: 'asyncWrapProviders executionAsyncResource triggerAsyncId',
    child_process: '_forkChild',
    console: 'context createTask profile profileEnd timeStamp',
    crypto:
      'Certificate Cipheriv Decipheriv DiffieHellman DiffieHellmanGroup ECDH KeyObject Sign Verify X509Certificate argon2 argon2Sync checkPrime checkPrimeSync createCipheriv createDecipheriv createDiffieHellman createDiffieHellmanGroup createECDH createPrivateKey createPublicKey createSecretKey createSign createVerify decapsulate diffieHellman encapsulate generateKey generateKeyPair generateKeyPairSync generateKeySync generatePrime generatePrimeSync getCipherInfo getDiffieHellman hkdf hkdfSync pbkdf2 pbkdf2Sync privateDecrypt privateEncrypt publicDecrypt publicEncrypt randomUUIDv7 scrypt scryptSync secureHeapUsed setEngine setFips sign verify',
    dns: 'Resolver getServers resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt setServers',
    'dns/promises':
      'Resolver getServers resolveAny resolveCaa resolveCname resolveMx resolveNaptr resolveNs resolvePtr resolveSoa resolveSrv resolveTlsa resolveTxt setServers',
    http: '_connectionListener setGlobalProxyFromEnv setMaxIdleHTTPParsers',
    module: '_debug _initPaths findPackageJSON',
    net: 'Stream _createServerHandle _normalizeArgs',
    path: '_makeLong',
    'path/posix': '_makeLong posix win32',
    perf_hooks: 'eventLoopUtilization timerify',
    process:
      '_debugEnd _debugProcess _fatalException _getActiveHandles _getActiveRequests _kill _linkedBinding _preload_modules _rawDebug _startProfilerIdleNotifier _stopProfilerIdleNotifier _tickCallback abort allowedNodeEnvironmentFlags availableMemory binding chdir constrainedMemory debugPort dlopen domain execArgv execve features finalization getActiveResourcesInfo getBuiltinModule getegid geteuid getgid getgroups getuid hrtime initgroups loadEnvFile moduleLoadList openStdin ref report resourceUsage setSourceMapsEnabled setegid seteuid setgid setgroups setuid sourceMapsEnabled threadCpuUsage title umask unref uptime',
    punycode: 'decode encode toASCII toUnicode ucs2 version',
    repl: 'REPLServer REPL_MODE_SLOPPY REPL_MODE_STRICT Recoverable isValidSyntax start writer',
    sqlite: 'Session StatementSync backup constants',
    sys: 'MIMEParams MIMEType TextDecoder TextEncoder _errnoException _exceptionWithHostPort _extend aborted callbackify convertProcessSignalToExitCode debug debuglog deprecate diff format formatWithOptions getCallSites getSystemErrorMap getSystemErrorMessage getSystemErrorName inherits inspect isArray isDeepStrictEqual parseArgs parseEnv promisify setTraceSigInt stripVTControlCharacters styleText toUSVString transferableAbortController transferableAbortSignal types',
    tls: 'SecureContext convertALPNProtocols createSecureContext getCACertificates getCiphers rootCertificates setDefaultCACertificates',
    url: 'URLPattern fileURLToPathBuffer',
    util: '_errnoException _exceptionWithHostPort convertProcessSignalToExitCode getCallSites setTraceSigInt transferableAbortController transferableAbortSignal',
    'util/types': 'isExternal isFloat16Array',
    v8: 'GCProfiler cachedDataVersionTag getCppHeapStatistics getHeapCodeStatistics getHeapSnapshot isStringOneByteRepresentation promiseHooks queryObjects setHeapSnapshotNearHeapLimit startCpuProfile startupSnapshot stopCoverage takeCoverage writeHeapSnapshot',
    vm: 'createScript measureMemory',
    worker_threads:
      'SHARE_ENV isInternalThread locks moveMessagePortToContext postMessageToThread resourceLimits threadName',
  }).map(([name, names]) => [`node:${name}`, names.split(' ')] as const),
);

/** By object: the programs of one realm share it. */
const taken = new SafeWeakMap<object, readonly string[]>();

/** At a program's `require` or `import`: `process.getBuiltinModule` is none in Node. */
export function takeBuiltinNames<T extends object>(builtin: T): T {
  if (!taken.has(builtin)) taken.set(builtin, ObjectKeys(builtin));
  return builtin;
}

export function addBuiltinNames(to: Set<string>, id: string, builtin: object): void {
  addAll(to, taken.get(builtin));
  addAll(to, LACKED.get(id));
}

function addAll(to: Set<string>, names: readonly string[] = []): void {
  for (let i = 0; i < names.length; i++) to.add(names[i] as string);
}
