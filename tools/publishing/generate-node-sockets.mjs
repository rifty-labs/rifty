// `net.BlockList`, `net.SocketAddress` and `dns.Resolver` as the file their first use reads (ADR-0640) → runtime-js
// `builtins/node-sockets/generated/node-sockets.js`: rifty's `builtins/node-sockets/sockets.ts` with
// Node v24.16.0's `lib/{dgram,internal/{blocklist,dgram,socketaddress,dns/{utils,callback_resolver,promises}}}.js` (vendored, pinned, unedited, ADR-0574)
// in it. What it shares with the bundle comes as `host`; the Node files' ids are checked against `sockets.ts`.
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  loadsOf,
  nodeLicensePart,
  vendorReader,
} from './node-sources.mjs';
import { LINK } from './third-party-notices.mjs';

const mode = cliMode(process.argv, 'generate-node-sockets.mjs', 'ADR-0574');

const vendor = fileURLToPath(new URL('./node-sockets/vendor/', import.meta.url));
const out = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/node-sockets/generated', import.meta.url),
);
const PINS = {
  'lib/dgram.js': '549ed75e584e648f185581b04774ec93afd43d72653bdd0cb5bd2c69f96cdff1',
  'lib/internal/blocklist.js': 'bb4d6987dc2f1e22022a1b717ae1da1a8bd769632afa0a856cf260af29a41d50',
  'lib/internal/socketaddress.js':
    '95cb2dcb091311231f62fc08bddc62e00b1db85d915452055821c7597a16248a',
  'lib/internal/dgram.js': '73e0473fab2c7cbd9316a0336bfa0ed240225f729c12ab001175c64551db0d10',
  'lib/internal/dns/utils.js': '551792e7d334ab57d7be038458753365bf089f0c550f27c4bc1a16575f2f64ff',
  'lib/internal/dns/callback_resolver.js':
    '40546f29bdb814a2e5079eb94e424c31acda1a66adf74336333da1b2508c7480',
  'lib/internal/dns/promises.js':
    '4ec3decfd8904de186de4f02704f064c320480ac6895f678430b1cc96a67d8b9',
  LICENSE: '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18',
};
const COMMON = [
  "internalBinding('block_list')",
  "require('internal/errors')",
  "require('internal/util')",
  "require('internal/util/inspect')",
  "require('internal/validators')",
  "require('internal/worker/js_transferable')",
];
/** Module → the exact ids it may load; anything else is drift (a new upstream input). */
const IMPORTS = {
  'internal/socketaddress': [...COMMON, "require('internal/url')"].sort(),
  'internal/blocklist': [
    ...COMMON,
    "internalBinding('symbols')",
    "require('internal/socketaddress')",
  ].sort(),
  'internal/dgram': [
    "internalBinding('udp_wrap')",
    "internalBinding('uv')",
    "require('dns')",
    "require('internal/errors')",
    "require('internal/util')",
    "require('internal/validators')",
  ],
  dgram: [
    "internalBinding('constants')",
    "internalBinding('udp_wrap')",
    "require('buffer')",
    "require('cluster')",
    "require('diagnostics_channel')",
    "require('events')",
    "require('internal/async_hooks')",
    "require('internal/blocklist')",
    "require('internal/buffer')",
    "require('internal/dgram')",
    "require('internal/errors')",
    "require('internal/events/abort_listener')",
    "require('internal/net')",
    "require('internal/util')",
    "require('internal/util/types')",
    "require('internal/validators')",
  ],
  'internal/dns/utils': [
    "internalBinding('cares_wrap')",
    "require('internal/errors')",
    "require('internal/net')",
    "require('internal/options')",
    "require('internal/v8/startup_snapshot')",
    "require('internal/validators')",
  ],
  'internal/dns/callback_resolver': [
    "internalBinding('cares_wrap')",
    "require('internal/dns/utils')",
    "require('internal/errors')",
    "require('internal/perf/observe')",
    "require('internal/validators')",
  ],
  'internal/dns/promises': [
    "internalBinding('cares_wrap')",
    "require('internal/dns/utils')",
    "require('internal/errors')",
    "require('internal/net')",
    "require('internal/perf/observe')",
    "require('internal/validators')",
  ],
};

const { vendored, sources, digest } = vendorReader(vendor, PINS, 'ADR-0574');

async function wrapped(id) {
  const text = await vendored(`lib/${id}.js`);
  const ids = [...loadsOf(text)].sort();
  if (JSON.stringify(ids) !== JSON.stringify(IMPORTS[id]))
    throw new Error(`node-sockets anchor drift: ${id} loads ${ids.join(', ')}`);
  return `modules[${JSON.stringify(id)}] = function (exports, require, module) {\n${text}\n};`;
}
// One by one: the digest is of the files in the order they were read.
const wrappers = [];
for (const id of Object.keys(IMPORTS)) wrappers.push(await wrapped(id));
const lib = `export default function createNodeSockets(primordials, bind, internalBinding, process) {
const modules = { __proto__: null };
${wrappers.join('\n')}
const loaded = { __proto__: null };
const load = (id) => {
  if (!(id in modules)) return bind(id);
  if (!(id in loaded)) {
    const module = { exports: {} };
    modules[id](module.exports, load, module);
    loaded[id] = module.exports;
  }
  return loaded[id];
};
// Read as properties: esbuild renames Node's class that shares a name with a variable around it.
return {
  BlockList: load('internal/blocklist').BlockList,
  SocketAddress: load('internal/socketaddress').SocketAddress,
  dgram: () => load('dgram'),
  resolvers: {
    callback: load('internal/dns/callback_resolver').Resolver,
    promise: load('internal/dns/promises').Resolver,
  },
};
}`;

/** What the file takes from the bundle (`builtins/node-sockets/index.ts`), by the module it is imported from. */
const HOST = {
  '@riftydev/io': [
    'Buffer',
    'NotImplementedError',
    'loadBuiltin',
    'markTransferMode',
    'nodeEventsShared',
    'nodeInternals',
    'primordials',
  ],
  '@riftydev/io/internal': ['bindFrame', 'isIP'],
  '../../internal/event-loop-keepalive.ts': ['readByLoop'],
  '../../internal/clone-marks.ts': ['markAsUncloneable'],
  '../../internal/node-validators.ts': ['nodeError'],
  '../../internal/posix-file-url.ts': ['URLConstructor'],
  '../host-async-hold.ts': ['holdHostIo'],
  '../pool-request.ts': ['askPool'],
  '../timers.ts': ['setImmediate'],
  '../process-bootstrap-identity.ts': ['sameRealmCallbacks'],
  '../process-public.ts': ['publicNodeProcess'],
  '../timers-poll.ts': ['pollCallbackQueue'],
  '../util.ts': ['deprecate', 'inspect', 'promisify'],
};
const NODE_FILE = './generated/lib-sockets.js';
const parts = {
  name: 'parts',
  setup(b) {
    b.onResolve({ filter: /.*/ }, ({ path }) =>
      path === NODE_FILE || path in HOST ? { path, namespace: 'part' } : undefined,
    );
    b.onLoad({ filter: /.*/, namespace: 'part' }, ({ path }) => ({
      contents: path === NODE_FILE ? lib : `export const { ${HOST[path].join(', ')} } = host;`,
    }));
  },
};
const { outputFiles, metafile } = await build({
  // Not `globalName`: esbuild's export helpers call the realm's `Object.defineProperty` as the file runs.
  stdin: {
    contents:
      "import { nodeSockets } from './sockets.ts';\nmodule.exports = nodeSockets;\nexport {};",
    resolveDir: dirname(out),
  },
  logOverride: { 'commonjs-variable-in-esm': 'silent' },
  absWorkingDir: dirname(out),
  bundle: true,
  write: false,
  metafile: true,
  format: 'iife',
  target: 'es2022',
  // Names stay without a helper: Node's stack traces and the classes' own.
  minifySyntax: true,
  minifyWhitespace: true,
  legalComments: 'none',
  banner: { js: "'use strict';" },
  footer: { js: '//# sourceURL=node:internal/blocklist' },
  plugins: [parts],
});
const inputs = Object.keys(metafile.inputs).filter(
  (path) => !path.startsWith('part:') && path !== '<stdin>',
);
if (
  inputs.sort().join() !==
  'block-list.ts,name-channel.ts,name-service.ts,sockets.ts,system-error.ts,udp.ts'
)
  throw new Error(`node-sockets.js would carry ${inputs.join(', ')}: add to HOST`);
const license = await vendored('LICENSE');
const sha = digest();
const files = {
  'node-sockets.js': `// Generated by tools/publishing/generate-node-sockets.mjs; do not edit. ADR-0640.\n// Node ${NODE} lib/{dgram,internal/{blocklist,dgram,socketaddress,dns/{utils,callback_resolver,promises}}}.js; sources sha256 ${sha}; esbuild ${esbuildVersion}. MIT, node.LICENSE.\n${LINK}\n${outputFiles[0].text}`,
  'asset-url.ts': `// Generated by tools/publishing/generate-node-sockets.mjs; do not edit. ADR-0640.
/** The file beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const nodeSocketsUrl = (): string => new URL('./node-sockets.js', import.meta.url).href;
`,
  'lib-sockets.d.ts': `// Generated by tools/publishing/generate-node-sockets.mjs; do not edit.
/** Node ${NODE} \`lib/{dgram,internal/{blocklist,dgram,socketaddress,dns/{utils,callback_resolver,promises}}}.js\` over what they load. Inside \`node-sockets.js\`. */
export default function createNodeSockets(
  primordials: Readonly<Record<string, unknown>>,
  require: (id: string) => unknown,
  internalBinding: (id: string) => unknown,
  process: object,
): {
  readonly BlockList: { isBlockList(value: unknown): boolean };
  readonly SocketAddress: object;
  dgram(): { readonly Socket: { readonly prototype: { bind: (...args: unknown[]) => unknown } } };
  readonly resolvers: Readonly<Record<'callback' | 'promise', never>>;
};
`,
  'node.LICENSE': `${nodeLicensePart(license).trimEnd()}\n`,
  'sources.json': `${JSON.stringify({ node: NODE, esbuild: esbuildVersion, sha256: sha, sources }, null, 2)}\n`,
};
await emit(mode, out, files, 'node-sockets', 'pnpm node-sockets:generate');
console.log(
  `node-sockets ${mode}: Node ${NODE}, ${Buffer.byteLength(files['node-sockets.js'])} bytes, ${sha}`,
);
