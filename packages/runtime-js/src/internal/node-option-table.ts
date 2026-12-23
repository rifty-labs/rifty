/**
 * Node v24.16.0's options (`getCLIOptionsInfo()`, checked against live Node by
 * `node-command-line.test.ts`) and what rifty does with each.
 *
 * A name's marks: `!` not allowed in NODE_OPTIONS; `^` per process, so a Worker's
 * `execArgv` may not carry it; `*` honoured; `.` accepted and without effect here
 * (engine tuning, caches, a browser's own TLS store, a setting of an option refused or named below). No mark:
 * the program runs without what `RUNS_WITHOUT` lists, stderr naming it; any other option would
 * change the program's result without a word, so using it is a named `NotImplementedError`.
 */

export type NodeOptionType =
  | 'noop'
  | 'bool'
  /** Boolean, on by default: naming it changes nothing; `--no-…` follows its marks. */
  | 'bool+'
  | 'number'
  | 'string'
  | 'list'
  /** V8's own: `v8` boolean, `v8:int` / `v8:size_t` a number given only as `=n`. */
  | 'v8'
  | 'v8:int'
  | 'v8:size_t';

export interface NodeOption {
  readonly type: NodeOptionType;
  readonly inNodeOptions: boolean;
  readonly perProcess: boolean;
  readonly support: 'honoured' | 'inert' | 'gap';
  /** A gap the program runs with: what is missing. */
  readonly missing: string | undefined;
}

/**
 * By what is missing, the options a program runs without: a diagnostic, a feature whose own use
 * fails where the program asks for it, a limit rifty does not hold.
 */
const RUNS_WITHOUT: Readonly<Record<string, string>> = {
  'vm.SourceTextModule is not implemented': 'experimental-vm-modules',
  'gc is not defined': 'expose-gc',
  'localStorage and sessionStorage are not implemented': 'experimental-webstorage',
  'ShadowRealm is not implemented': 'experimental-shadow-realm harmony-shadow-realm',
  'EventSource is there only where the browser has it': 'experimental-eventsource',
  'native addons are not loaded': 'experimental-addon-modules',
  'http.maxHeaderSize stays 16384 and is not enforced': 'max-http-header-size',
  'the browser decides TLS versions and ciphers': `tls-min-v1.0 tls-min-v1.1 tls-min-v1.2
    tls-min-v1.3 tls-max-v1.2 tls-max-v1.3 tls-cipher-list`,
  'node:test is not implemented': `experimental-test-module-mocks experimental-test-coverage
    test-only test-randomize test-random-seed test-rerun-failures test-isolation test-shard
    test-global-setup test-concurrency test-timeout test-force-exit test-update-snapshots
    test-name-pattern test-skip-pattern test-reporter test-reporter-destination
    test-coverage-include test-coverage-exclude test-coverage-functions test-coverage-lines
    test-coverage-branches`,
  'stack traces are not mapped yet': 'enable-source-maps',
  'no debugger can attach yet': `inspect experimental-network-inspection
    experimental-worker-inspection experimental-storage-inspection
    experimental-inspector-network-resource`,
  'no profile is written yet': `cpu-prof heap-prof prof perf-prof perf-basic-prof
    perf-basic-prof-only-functions`,
  'no heap snapshot is written yet': 'heapsnapshot-near-heap-limit',
  'no report is written yet': 'report-uncaught-exception report-on-fatalerror',
  'the signal writes no heap snapshot and keeps its default effect': 'heapsnapshot-signal',
  'the signal writes no report and keeps its default effect': 'report-signal report-on-signal',
  'no trace file is written yet': 'trace-event-categories',
  'no TLS keys are logged yet': 'tls-keylog',
  'warnings still go to stderr': 'redirect-warnings',
  'pending deprecations are not reported yet': 'pending-deprecation',
  'a fatal error still ends with the version of Node': 'extra-info-on-fatal-exception',
  'nothing is traced yet': `trace-env trace-env-js-stack trace-env-native-stack trace-exit
    trace-promises trace-require-module trace-sigint trace-sync-io trace-tls trace-uncaught
    trace-gc trace-gc-verbose trace-opt trace-deopt print-bytecode`,
};
const MISSING = new Map(
  Object.entries(RUNS_WITHOUT).flatMap(([missing, names]) =>
    names.split(/\s+/u).map((name) => [name, missing] as const),
  ),
);

const NAMES: Record<NodeOptionType, string> = {
  noop: `experimental-report. experimental-modules. experimental-abortcontroller. http-parser.
    experimental-fetch. experimental-quic. experimental-wasi-unstable-preview1.
    experimental-top-level-await. experimental-json-modules. experimental-global-webcrypto.
    node-memory-debug^. experimental-specifier-resolution. experimental-global-customevent.
    experimental-worker. experimental-wasm-modules. napi-modules. experimental-test-snapshots!.`,
  bool: `tls-max-v1.3 use-env-proxy experimental-addon-modules trace-env allow-addons.
    trace-promises force-context-aware. disable-sigusr1. allow-wasi. trace-tls permission
    allow-inspector. preserve-symlinks-main allow-child-process. allow-worker.
    experimental-vm-modules inspect-brk report-on-signal inspect-wait experimental-transform-types*
    track-heap-objects. enable-source-maps test-only tls-min-v1.0 test-randomize
    trace-env-native-stack report-exclude-network. throw-deprecation* trace-deprecation*
    disable-wasm-trap-handler^. watch entry-url openssl-shared-config^. trace-sigint^ cpu-prof
    zero-fill-buffers^. experimental-webstorage openssl-legacy-provider^. force-fips^
    experimental-shadow-realm preserve-symlinks trace-env-js-stack trace-sync-io
    debug-arraybuffer-allocations^. report-compact^. tls-min-v1.3 enable-fips^
    report-on-fatalerror^ trace-uncaught experimental-import-meta-resolve*
    experimental-print-required-tla use-bundled-ca^. tls-min-v1.1 use-system-ca^.
    verify-base-objects. experimental-eventsource trace-warnings* inspect use-openssl-ca^.
    heap-prof trace-exit node-snapshot^. frozen-intrinsics report-exclude-env.
    force-node-api-uncaught-exceptions-policy. watch-preserve-output insecure-http-parser
    tls-max-v1.2 tls-min-v1.2 pending-deprecation report-uncaught-exception
    test-udp-no-try-send! expose-internals! experimental-inspector-network-resource! debug!
    build-snapshot! print!* interactive! test-force-exit! inspect-brk-node! help!^
    experimental-network-inspection! test! completion-bash!^ v8-options!^
    experimental-test-module-mocks! experimental-test-coverage! prof-process!
    test-update-snapshots! experimental-default-config-file! check!*
    experimental-worker-inspection! experimental-storage-inspection! version!^* debug-brk!`,
  'bool+': `experimental-detect-module force-async-hooks-checks. strip-types*
    experimental-sqlite require-module network-family-autoselection. deprecation*
    async-context-frame addons global-search-paths experimental-repl-await.
    experimental-websocket experimental-global-navigator warnings* experimental-require-module
    extra-info-on-fatal-exception`,
  number: `v8-pool-size^. secure-heap-min^. secure-heap^. heapsnapshot-near-heap-limit
    test-coverage-functions test-coverage-lines heap-prof-interval. cpu-prof-interval.
    network-family-autoselection-attempt-timeout. test-coverage-branches test-random-seed
    max-http-header-size test-concurrency! test-timeout!`,
  string: `inspect-port. heapsnapshot-signal test-rerun-failures diagnostic-dir.
    inspect-publish-uid. cpu-prof-dir. input-type* max-old-space-size-percentage. dns-result-order*
    report-signal heap-prof-dir. snapshot-blob^ unhandled-rejections* test-isolation disable-proto^
    localstorage-file. trace-event-file-pattern^. trace-event-categories^ report-dir^.
    test-global-setup openssl-config^ report-filename^. tls-cipher-list^ trace-require-module
    test-shard use-largepages^. watch-kill-signal redirect-warnings icu-data-dir^ heap-prof-name.
    title^* tls-keylog cpu-prof-name. run!^ experimental-sea-config!^ eval!*
    build-snapshot-config! experimental-config-file!`,
  list: `test-skip-pattern test-coverage-exclude experimental-loader allow-fs-read allow-fs-write
    conditions* test-coverage-include import* test-reporter-destination watch-path
    test-name-pattern test-reporter require* disable-warning* security-revert!^ env-file!*
    env-file-if-exists!*`,
  v8: `perf-prof-unwinding-info^. expose-gc^ enable-etw-stack-walking^. perf-basic-prof^
    perf-prof^ jitless^ abort-on-uncaught-exception^ interpreted-frames-native-stack^.
    perf-basic-prof-only-functions^ disallow-code-generation-from-strings^
    harmony-shadow-realm!^ prof!^`,
  'v8:int': 'stack-trace-limit^*',
  'v8:size_t': 'max-semi-space-size^. max-old-space-size^. max-heap-size^.',
};

/**
 * V8 flags Node hands on without listing them. Only these are known here: any other name is
 * reported as Node reports one V8 does not know, though V8 has hundreds (compat process.md).
 */
const V8_ONLY: Partial<Record<NodeOptionType, string>> = {
  v8: `harmony. opt. turbofan. maglev. sparkplug. always-sparkplug. lazy. optimize-for-size.
    lite-mode single-threaded. gc-global. max-lazy. flush-bytecode. compilation-cache.
    incremental-marking. concurrent-recompilation. wasm-tier-up. wasm-lazy-compilation.
    predictable trace-gc trace-gc-verbose trace-opt trace-deopt allow-natives-syntax use-strict
    print-bytecode expose-externalize-string harmony-temporal`,
  'v8:int': 'stack-size. gc-interval. random-seed',
  'v8:size_t': 'min-semi-space-size. initial-heap-size. initial-old-space-size.',
};

function read(
  into: Map<string, NodeOption>,
  names: Partial<Record<NodeOptionType, string>>,
  v8Only: boolean,
): void {
  for (const [type, list] of Object.entries(names)) {
    for (const word of list.trim().split(/\s+/u)) {
      const marks = /[!^*.]*$/u.exec(word)?.[0] ?? '';
      const name = word.slice(0, word.length - marks.length);
      into.set(`--${name}`, {
        type: type as NodeOptionType,
        inNodeOptions: !v8Only && !marks.includes('!'),
        perProcess: v8Only || marks.includes('^'),
        missing: MISSING.get(name),
        support: marks.includes('*') ? 'honoured' : marks.includes('.') ? 'inert' : 'gap',
      });
    }
  }
}

export const NODE_OPTIONS: ReadonlyMap<string, NodeOption> = (() => {
  const table = new Map<string, NodeOption>();
  read(table, NAMES, false);
  read(table, V8_ONLY, true);
  return table;
})();

/** `name=`: only the `--name=value` spelling; `name <arg>`: only before an operand. */
export const NODE_OPTION_ALIASES: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries({
    '-e': ['--eval'],
    '-p': ['--print'],
    '-pe': ['--print', '--eval'],
    '--print <arg>': ['-pe'],
    '-c': ['--check'],
    '-C': ['--conditions'],
    '-r': ['--require'],
    '-v': ['--version'],
    '-h': ['--help'],
    '-i': ['--interactive'],
    '--loader': ['--experimental-loader'],
    '--experimental-strip-types': ['--strip-types'],
    '--enable-network-family-autoselection': ['--network-family-autoselection'],
    '--es-module-specifier-resolution': ['--experimental-specifier-resolution'],
    '--experimental-test-isolation': ['--test-isolation'],
    '--prof-process': ['--prof-process', '--'],
    '--inspect=': ['--inspect-port', '--inspect'],
    '--inspect-brk=': ['--inspect-port', '--inspect-brk'],
    '--inspect-brk-node=': ['--inspect-port', '--inspect-brk-node'],
    '--inspect-wait=': ['--inspect-port', '--inspect-wait'],
    '--debug-port': ['--inspect-port'],
    '--debug=': ['--debug'],
    '--debug-brk=': ['--debug-brk'],
    '--trace-events-enabled': ['--trace-event-categories', 'v8,node,node.async_hooks'],
    '--security-reverts': ['--security-revert'],
    '--report-directory': ['--report-dir'],
  }),
);

/** What a given option turns on with it (Node's `Implies`), of the options rifty acts on. */
export const NODE_OPTION_IMPLIES: ReadonlyMap<string, readonly string[]> = new Map([
  ['--experimental-transform-types', ['--strip-types', '--enable-source-maps']],
]);
