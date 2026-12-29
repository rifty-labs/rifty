/**
 * Functions of Node's modules that few programs call: this file, what is beside it and Node's own
 * `internal/mime`, `internal/util/diff`, `internal/assert/myers_diff`, `internal/util/parse_args`,
 * `internal/histogram`, `internal/perf/event_loop_delay` and `tls.checkServerIdentity` are
 * `node-members.js` (`tools/publishing/generate-node-members.mjs`); `index.ts` reads it at the first call.
 */
import {
  NotImplementedError,
  loadBuiltin,
  netHandles,
  nodeInternals,
  primordials,
} from '@riftydev/io';
import { loopTime } from '@riftydev/io/internal';
import { loopHolds } from '../../internal/event-loop-keepalive.ts';
import { ERR_INVALID_ARG_TYPE, nodeError, validators } from '../../internal/node-validators.ts';
import { spawnSyncBinding } from '../../internal/spawn-methods.ts';
import { inspect } from '../../repl/inspect.ts';
import { coverProcess } from '../../v8-coverage/process.ts';
import { sessionClass } from '../../v8-coverage/session.ts';
import { deprecate } from '../util.ts';
import { createGetCallSites } from './call-sites.ts';
import { cluster } from './cluster.ts';
import { createFileHandles } from './file-handle.ts';
import utilDiff from './generated/internal-diff.js';
import eventLoopDelay from './generated/internal-event-loop-delay.js';
import nodeHistogram from './generated/internal-histogram.js';
import mime from './generated/internal-mime.js';
import myersDiff from './generated/internal-myers-diff.js';
import parseArgsUtils from './generated/internal-parse-args-utils.js';
import nodeParseArgs from './generated/internal-parse-args.js';
import tls from './generated/tls.js';
import { type Repeat, performanceBinding } from './histogram-handle.ts';
import { processMembers } from './process-members.ts';
import { systemErrors } from './system-errors.ts';
import { createTlsClasses } from './tls-classes.ts';

const codes = {
  ERR_INVALID_MIME_SYNTAX: nodeError(
    TypeError,
    'ERR_INVALID_MIME_SYNTAX',
    (_, production: string, text: string, at: number) =>
      `The MIME syntax for a ${production} in "${text}" is invalid${at === -1 ? '' : ` at ${at}`}`,
  ),
  ERR_OUT_OF_RANGE: nodeError(
    RangeError,
    'ERR_OUT_OF_RANGE',
    (_, name: string, range: string, value: unknown) =>
      `The value of "${name}" is out of range. It must be ${range}. Received ${received(value)}`,
  ),
  ERR_INVALID_ARG_VALUE: nodeError(
    TypeError,
    'ERR_INVALID_ARG_VALUE',
    (_, name: string, value: unknown, reason: string) =>
      `The argument '${name}' ${reason}. Received ${inspect(value)}`,
  ),
  ERR_TLS_CERT_ALTNAME_FORMAT: nodeError(
    SyntaxError as ErrorConstructor,
    'ERR_TLS_CERT_ALTNAME_FORMAT',
    () => 'Invalid subject alternative name string',
  ),
  ERR_TLS_CERT_ALTNAME_INVALID: nodeError(
    Error,
    'ERR_TLS_CERT_ALTNAME_INVALID',
    (self, reason: string, host: string, cert: unknown) => {
      Object.assign(self, { reason, host, cert });
      return `Hostname/IP does not match certificate's altnames: ${reason}`;
    },
  ),
};

/** Node's `addNumericalSeparator`, past 32 bits. */
function received(value: unknown): string {
  return Number.isInteger(value) && Math.abs(value as number) > 2 ** 32
    ? String(value).replace(/\B(?=(\d{3})+$)/g, '_')
    : inspect(value);
}

let names: Map<number, readonly (string | undefined)[]> | undefined;
/** Made by its first reader: a program may have replaced built-ins before `parseArgs` or another opens the file. */
const systemErrorNames = () => {
  names ??= new Map(
    systemErrors.split('\n').map((line) => {
      const [, number, name, message] = /^(\S+) (\S+) (.*)$/.exec(line) as RegExpExecArray;
      return [Number(number), [name, message]] as const;
    }),
  );
  return names;
};
function systemError(err: unknown, part: 0 | 1): string {
  if (typeof err !== 'number') throw new ERR_INVALID_ARG_TYPE('err', 'number', err);
  if (err >= 0 || !Number.isSafeInteger(err))
    throw new codes.ERR_OUT_OF_RANGE('err', 'a negative integer', err);
  return systemErrorNames().get(err)?.[part] ?? `Unknown system error ${err}`;
}

const errors = { codes };
// Not taken apart here: a name of this scope makes esbuild rename Node's class or function of it.
const mimeModule = () => mime(primordials, () => errors);
const diffModule = () =>
  utilDiff(primordials, (id) =>
    id === 'internal/validators' ? validators : myersDiff(primordials, () => errors),
  );
const identity = () =>
  tls(primordials, codes, {
    isIP: (value) => (loadBuiltin('net') as { isIP(value: unknown): number }).isIP(value),
    canonicalizeIP,
  });

type Internals = Parameters<typeof nodeInternals>[0];
/** `require` of one of Node's files: `own` ids, else the realm's one copy. */
const requiring = (own: Record<string, unknown>) => (id: string) =>
  own[id] ?? nodeInternals(id as Internals);
const internalUtil = () => ({
  kEmptyObject: (primordials.ObjectFreeze as typeof Object.freeze)({ __proto__: null }),
  customInspectSymbol: (primordials.SymbolFor as typeof Symbol.for)('nodejs.util.inspect.custom'),
});

/** As inet_ntop prints an address; `undefined` for no address. */
function canonicalizeIP(given: string): string | undefined {
  const text = given.replace(/%.*$/s, ''); // the zone, as inet_pton
  const kind = (loadBuiltin('net') as { isIP(value: string): number }).isIP(text);
  if (kind !== 6) return kind === 4 ? text : undefined;
  // Not the global one: a program may stub it.
  const { URL } = loadBuiltin('url') as { URL: typeof globalThis.URL };
  const host = new URL(`http://[${text}]`).hostname.slice(1, -1);
  return host.replace(/^::ffff:(\w+):(\w+)$/, (_, high: string, low: string) => {
    const bits = (Number.parseInt(high, 16) * 65536 + Number.parseInt(low, 16)) >>> 0;
    return `::ffff:${[24, 16, 8, 0].map((shift) => (bits >>> shift) & 255).join('.')}`;
  });
}

const constantsOf = (id: string) => (loadBuiltin(id) as { constants: object }).constants;
/** `lib/internal/bootstrap/realm.js`: `processBindingAllowList`, `legacyWrapperList`. */
const bindingNames = () =>
  (
    'buffer cares_wrap config constants contextify fs fs_event_wrap icu inspector ' +
    'js_stream os pipe_wrap process_wrap spawn_sync stream_wrap tcp_wrap tls_wrap tty_wrap ' +
    'udp_wrap uv zlib util'
  ).split(' ');
/** Node's `process.binding('constants').trace`: each phase's letter. */
const trace = () =>
  Object.fromEntries(
    (
      'BEGIN=66 END=69 COMPLETE=88 INSTANT=73 ' +
      'ASYNC_BEGIN=83 ASYNC_STEP_INTO=84 ASYNC_STEP_PAST=112 ASYNC_END=70 ' +
      'NESTABLE_ASYNC_BEGIN=98 NESTABLE_ASYNC_END=101 NESTABLE_ASYNC_INSTANT=110 FLOW_BEGIN=115 ' +
      'FLOW_STEP=116 FLOW_END=102 METADATA=77 COUNTER=67 ' +
      'SAMPLE=80 CREATE_OBJECT=78 SNAPSHOT_OBJECT=79 DELETE_OBJECT=68 ' +
      'MEMORY_DUMP=118 MARK=82 CLOCK_SYNC=99 ENTER_CONTEXT=40 ' +
      'LEAVE_CONTEXT=41 LINK_IDS=61'
    )
      .split(' ')
      .map((phase) => phase.split('='))
      .map(([name, code]) => [`TRACE_EVENT_PHASE_${name}`, Number(code)]),
  );
let constants: object | undefined;
/** Node's `process.binding('natives')` without `internal/*`; a source is Node's own file, not here. */
const nativeNames = () =>
  (
    '_http_agent _http_client _http_common _http_incoming _http_outgoing _http_server ' +
    '_stream_duplex _stream_passthrough _stream_readable _stream_transform _stream_wrap ' +
    '_stream_writable _tls_common _tls_wrap assert assert/strict async_hooks buffer ' +
    'child_process cluster console constants crypto dgram diagnostics_channel dns ' +
    'dns/promises domain events fs fs/promises http http2 https inspector ' +
    'inspector/promises module net os path path/posix path/win32 perf_hooks process ' +
    'punycode querystring quic readline readline/promises repl sea sqlite stream ' +
    'stream/consumers stream/promises stream/web string_decoder sys test test/reporters ' +
    'timers timers/promises tls trace_events tty url util util/types v8 vm wasi ' +
    'worker_threads zlib configs'
  ).split(' ');
const natives = () =>
  Object.defineProperties(
    {},
    Object.fromEntries(
      nativeNames().map((id) => [
        id,
        {
          get(): never {
            throw new NotImplementedError(`process.binding.natives.${id}`);
          },
          enumerable: true,
          configurable: true,
        },
      ]),
    ),
  );

let uvBinding: object | undefined;
/** Node's `process.binding('uv')`: `util`'s table of system errors. */
const makeUv = () => {
  const binding: Record<string, unknown> = {
    errname: (...given: unknown[]) => systemError(given[0], 0),
  };
  for (const [value, [name]] of systemErrorNames())
    Object.defineProperty(binding, `UV_${name}`, { value, enumerable: true });
  return Object.assign(binding, {
    getErrorMap: () => members.util.getSystemErrorMap(),
    getErrorMessage: (...given: unknown[]) => systemError(given[0], 1),
  });
};

let streamWrap: object | undefined;
/** Node's `process.binding('stream_wrap')`: no native stream here reads its state or its requests. */
const makeStreamWrap = () => {
  const refused = (name: string) => new NotImplementedError(`process.binding.stream_wrap.${name}`);
  return {
    get ShutdownWrap(): never {
      throw refused('ShutdownWrap');
    },
    get WriteWrap(): never {
      throw refused('WriteWrap');
    },
    kReadBytesOrError: 0,
    kArrayBufferOffset: 1,
    kBytesWritten: 2,
    kLastWriteWasAsync: 3,
    get streamBaseState(): never {
      throw refused('streamBaseState');
    },
  };
};

interface Utilization {
  idle: number;
  active: number;
  utilization: number;
}
const share = (idle: number, active: number): Utilization => ({
  idle,
  active,
  utilization: active / (idle + active),
});

const NO_SIGNAL_TRANSFER = 'the browser moves no AbortSignal to another thread';
const makeUtil = () => ({
  ...mimeModule(),
  ...diffModule(),
  getCallSites: createGetCallSites(codes.ERR_OUT_OF_RANGE),
  getSystemErrorName(err: unknown): string {
    return systemError(err, 0);
  },
  getSystemErrorMessage(err: unknown): string {
    return systemError(err, 1);
  },
  getSystemErrorMap: function getSystemErrorMap() {
    return new Map([...systemErrorNames()].map(([number, entry]) => [number, [...entry]]));
  },
  toUSVString(input: unknown): string {
    return `${input}`.replace(/\p{Surrogate}/gu, '\uFFFD');
  },
  isArray: deprecate(
    Array.isArray as (...args: unknown[]) => unknown,
    'The `util.isArray` API is deprecated. Please use `Array.isArray()` instead.',
    'DEP0044',
  ),
  _extend: deprecate(
    function _extend(target, source) {
      if (source === null || typeof source !== 'object') return target;
      for (const key of Object.keys(source).reverse())
        (target as Record<string, unknown>)[key] = (source as Record<string, unknown>)[key];
      return target;
    },
    'The `util._extend` API is deprecated. Please use Object.assign() instead.',
    'DEP0060',
  ),
  transferableAbortSignal(signal: unknown): never {
    if (!(signal instanceof AbortSignal))
      throw new ERR_INVALID_ARG_TYPE('signal', 'AbortSignal', signal);
    throw new NotImplementedError('util.transferableAbortSignal', NO_SIGNAL_TRANSFER);
  },
  transferableAbortController(): never {
    throw new NotImplementedError('util.transferableAbortController', NO_SIGNAL_TRANSFER);
  },
});
let util: ReturnType<typeof makeUtil> | undefined;
let tlsMembers: (ReturnType<typeof identity> & ReturnType<typeof createTlsClasses>) | undefined;

/** By module, as `index.ts` names them; one whose parts need other modules is made at its first use. Node's own functions: names and lengths are read. */
export const members = {
  coverProcess,
  get inspector() {
    return { Session: sessionClass(false) };
  },
  get inspectorPromises() {
    return { Session: sessionClass(true) };
  },
  /** `util.parseArgs` of one process, over its `argv` and the source its `-e` runs (`''`: a file). */
  parseArgs: (process: { readonly argv: unknown }, evalSource: () => string) =>
    nodeParseArgs(
      primordials,
      requiring({
        'internal/options': { getOptionValue: evalSource }, // asked for `--eval` only
        'internal/util': internalUtil(),
        'internal/util/parse_args/utils': parseArgsUtils(primordials, requiring({})),
      }),
      undefined,
      process,
    ),
  /** One program's, over the host's clock and that program's `setInterval`. */
  histograms(now: () => number, repeat: Repeat, markTransferMode: (value: object) => void) {
    const binding = performanceBinding(now, repeat);
    const own: Record<string, unknown> = {
      util: { inspect },
      'internal/util': internalUtil(),
      'internal/worker/js_transferable': {
        markTransferMode,
        kClone: primordials.Symbol('messaging_clone_symbol'),
        kDeserialize: primordials.Symbol('messaging_deserialize_symbol'),
      },
    };
    const histogram = nodeHistogram(primordials, requiring(own), () => binding);
    own['internal/histogram'] = histogram;
    return {
      createHistogram: histogram.createHistogram,
      monitorEventLoopDelay: eventLoopDelay(primordials, requiring(own), () => binding),
    };
  },
  cluster: { cluster },
  /** One of the realm: `fs.promises.open`'s class. */
  fileHandles: createFileHandles,
  get util() {
    util ??= makeUtil();
    return util;
  },
  get tls() {
    tlsMembers ??= { ...identity(), ...createTlsClasses() };
    return tlsMembers;
  },
  perf_hooks: {
    /** Node's `internal/perf/event_loop_utilization`, over the program's stretches of work (`io/src/util/cpu-time.ts`). */
    eventLoopUtilization(util1?: Utilization, util2?: Utilization): Utilization {
      const time = loopTime();
      if (time === null)
        throw new NotImplementedError(
          'perf_hooks.performance.eventLoopUtilization',
          'this host has no clock of a program’s work',
        );
      if (time === undefined) return { idle: 0, active: 0, utilization: 0 };
      const { idle, active } = time;
      if (util2 && util1) return share(util1.idle - util2.idle, util1.active - util2.active);
      return util1 ? share(idle - util1.idle, active - util1.active) : share(idle, active);
    },
  },
  /** Where there is no `node-crypto.wasm`: the isolate. */
  crypto: {
    X509Certificate: class {
      constructor(_buffer: unknown) {
        throw new NotImplementedError('crypto.X509Certificate');
      }
    },
  },
  process: {
    ...processMembers,
    getActiveResourcesInfo(): string[] {
      const holds = loopHolds();
      const of = (kind: string, but = 0) =>
        new Array(Math.max((holds[kind] ?? 0) - but, 0)).fill(kind);
      const { Timeout, Immediate, ...others } = holds;
      const connections = netHandles();
      const open = connections.filter((name) => name !== '-Timeout');
      return [
        ...Object.keys(others).flatMap((kind) => of(kind)),
        ...open,
        ...of('Timeout', connections.length - open.length),
        ...of('Immediate'),
      ];
    },
    binding(given: unknown): unknown {
      const name = String(given);
      if (name === 'constants') {
        constants ??= Object.assign(Object.create(null), {
          os: constantsOf('os'),
          fs: constantsOf('fs'),
          crypto: constantsOf('crypto'),
          zlib: constantsOf('zlib'),
          trace: Object.assign(Object.create(null), trace()),
          internal: Object.assign(Object.create(null), {
            EXTENSIONLESS_FORMAT_JAVASCRIPT: 0,
            EXTENSIONLESS_FORMAT_WASM: 1,
          }),
        });
        return constants;
      }
      if (name === 'natives') return natives();
      if (name === 'uv') {
        uvBinding ??= makeUv();
        return uvBinding;
      }
      if (name === 'stream_wrap') {
        streamWrap ??= makeStreamWrap();
        return streamWrap;
      }
      if (name === 'spawn_sync') {
        loadBuiltin('child_process'); // its `spawn`
        return spawnSyncBinding;
      }
      if (bindingNames().includes(name)) throw new NotImplementedError(`process.binding.${name}`);
      throw new Error(`No such module: ${name}`);
    },
  },
};
