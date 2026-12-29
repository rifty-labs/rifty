import {
  type BuiltinGroup,
  bindNodeInternalsUtil,
  registerBuiltin,
  registerHttpParser,
  registerNetAddresses,
  setEncodingNameFormat,
  setReceivedInspect,
} from '@riftydev/io';
import { setInspectFileHref } from '@riftydev/io/internal';
import { groupHooks } from '../../internal/group-hooks.ts';
import { fileURLFromResolvedPath } from '../../internal/posix-file-url.ts';
import { loadHttpParser } from '../../node-http-parser/load.ts';
import { betterSqlite3Binding } from '../better-sqlite3/index.ts';
import bufferModule from '../buffer.ts';
import consoleModule from '../console.ts';
import nodeConstants from '../constants.ts';
import { bindHashStreams } from '../crypto-hash.ts';
import cryptoModule from '../crypto.ts';
import diagnosticsChannelModule from '../diagnostics_channel.ts';
import { EventEmitter } from '../events.ts';
import fsModule, { promises as fsPromises } from '../fs.ts';
import {
  punycode,
  repl,
  sys,
  async_hooks,
  inspector,
  inspectorPromises,
  v8Module,
} from '../misc-stubs.ts';
import { ambientModule } from '../module.ts';
import { nodeAssert } from '../node-assert/index.ts';
import { nodeDomain } from '../node-domain/index.ts';
import { cluster } from '../node-members/index.ts';
import { nodeSockets } from '../node-sockets/index.ts';
import { dns, createHttp2 } from '../null-net-stubs.ts';
import osModule from '../os.ts';
import { parcelWatcher } from '../parcel-watcher/index.ts';
import pathModule from '../path.ts';
import { defaultPerfHooks } from '../perf_hooks.ts';
import { bindFileStdoutFactory } from '../process-file-stdout.ts';
import { publicNodeProcess } from '../process-public.ts';
import { installRootStreams } from '../process-streams.ts';
import querystringModule from '../querystring.ts';
import { streamConsumers } from '../stream.ts';
import stringDecoderModule from '../string_decoder.ts';
import timersModule, { timersPromises } from '../timers.ts';
import { createTls } from '../tls.ts';
import ttyModule from '../tty.ts';
import { installUrlInspect } from '../url-inspect.ts';
import urlModule from '../url.ts';
import utilTypesModule from '../util-types.ts';
import utilModule, { format as utilFormat } from '../util.ts';

let installed = false;

/** Rebind `node:process` and `node:test` to the program that starts: their cached namespaces go. */
export function refreshRuntimeJsProcessBuiltin(): void {
  registerBuiltin('process', publicNodeProcess);
  const { nodeTest } = groupHooks;
  for (const name in nodeTest?.builtins)
    registerBuiltin(name, nodeTest.builtins[name] as () => unknown);
  bindFileStdoutFactory(publicNodeProcess(), fsModule);
  if (installed) installRootStreams(publicNodeProcess());
}

/**
 * A group is what a worker entry can carry or leave out: `registerBuiltins([…])`, in
 * `module.builtinModules` order. A module no list names, and nothing listed imports, is not in that
 * entry's files. `net`, `http`, `https`, `sqlite`: `@riftydev/net` (ADR-0035).
 *
 * This one: what every realm that runs Node programs carries. `stream`, `stream/promises`:
 * `installRootStreams`; it rebinds `zlib` too, where `groups/zlib.ts` is listed. `readline`:
 * `groups/readline.ts`; `stream/web`: `groups/web-streams.ts`.
 */
export const baseBuiltins: BuiltinGroup = {
  builtins: {
    path: () => pathModule,
    // Node: `require('path/posix') === require('path').posix`, `path/win32` likewise.
    'path/posix': () => pathModule.posix,
    'path/win32': () => pathModule.win32,
    // Node's `lib/events.js` exports as they are (`@riftydev/io` events/).
    events: () => EventEmitter,
    util: () => utilModule,
    'util/types': () => utilTypesModule,
    querystring: () => querystringModule,
    url: () => urlModule,
    assert: nodeAssert,
    'assert/strict': () => nodeAssert().strict,
    // The assembled object itself (NOT copied into a fresh one): a copy would snapshot the live
    // `INSPECT_MAX_BYTES` getter and drop its setter.
    buffer: () => bufferModule,
    // `require('process')` returns the LIVE realm process (the spec-seeded one in a
    // kernel child, ADR-0157) so it === globalThis.process, like Node — but ONLY when
    // that is a rifty NodeProcess. In the in-process harness / parity runner
    // `globalThis.process` is the REAL Node process (wrong platform/arch), so fall
    // back to the rifty no-spec singleton there.
    process: publicNodeProcess,
    timers: () => timersModule,
    'timers/promises': () => timersPromises,
    fs: () => fsModule,
    'fs/promises': () => fsPromises,
    'stream/consumers': () => streamConsumers,
    'stream/web': undefined,
    child_process: undefined,
    worker_threads: undefined,
    os: () => osModule,
    crypto: () => {
      bindHashStreams();
      return cryptoModule;
    },
    console: () => consoleModule,
    diagnostics_channel: () => diagnosticsChannelModule,
    domain: nodeDomain,
    module: ambientModule,
    perf_hooks: defaultPerfHooks,
    tty: ttyModule,
    string_decoder: () => stringDecoderModule,
    dns: () => dns,
    'dns/promises': () => dns.promises,
    tls: createTls,
    dgram: () => nodeSockets().dgram(),
    http2: createHttp2,
    readline: undefined,
    'readline/promises': undefined,
    v8: v8Module,
    vm: undefined,
    wasi: undefined,
    async_hooks: () => async_hooks,
    inspector: () => inspector,
    'inspector/promises': () => inspectorPromises,
    repl: () => repl,
    constants: () => nodeConstants,
    punycode: () => punycode,
    sys: () => sys,
    cluster,
    zlib: undefined,
    // Not Node's: what the resolver gives `@parcel/watcher` for its binding (ADR-0730).
    'rifty:parcel-watcher': parcelWatcher,
    // What the resolver gives `better-sqlite3` for its addon (ADR-0743).
    'rifty:better-sqlite3': betterSqlite3Binding,
  },
  install() {
    // Node's internal inspect, captured before guest code: a guest's `util.inspect = …` reaches no
    // `node:events` message (MaxListeners warning, `ERR_UNHANDLED_ERROR`, `ERR_INVALID_ARG_TYPE`).
    bindNodeInternalsUtil(utilModule);
    // Captured, not read live: a guest's `util.format = …` must not reach ERR_UNKNOWN_ENCODING.
    setEncodingNameFormat((enc) => utilFormat('%s', enc));
    // Node's internal `inspect(v, { depth: -1 })` of an `ERR_INVALID_ARG_TYPE` value without a constructor name.
    const utilInspect = utilModule.inspect;
    setReceivedInspect((value) => utilInspect(value, { depth: -1 }));
    // Of the cwd, an absolute path: no guest-replaceable `path.resolve` step.
    setInspectFileHref((path) => fileURLFromResolvedPath(path).href);
    installUrlInspect();
    registerHttpParser(loadHttpParser);
    registerNetAddresses(nodeSockets);
    installed = true;
    refreshRuntimeJsProcessBuiltin();
  },
};
