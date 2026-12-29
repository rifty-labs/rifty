// Functions of Node's modules that few programs call, as the file the first use of one reads (ADR-0640)
// → runtime-js `builtins/node-members/generated/node-members.js`: rifty's `builtins/node-members/
// members.ts` with Node v24.16.0's `lib/internal/{mime,util/diff,assert/myers_diff}.js` whole and the
// host name check of `lib/tls.js` (vendored, pinned, unedited, ADR-0574) in it. What it shares with the
// bundle comes as `host`; each Node file's `require` ids are checked.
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

const mode = cliMode(process.argv, 'generate-node-members.mjs', 'ADR-0574');

const vendor = fileURLToPath(new URL('./node-members/vendor/', import.meta.url));
const out = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/node-members/generated', import.meta.url),
);
const PINS = {
  'lib/internal/mime.js': 'f34ca40f84cc35a00e0065d4a776bfc740f9ab132d94fe02367eb05fe469ed4a',
  'lib/internal/util/diff.js': 'a83310ac63406ef953c2b2440817d4771fc79af5985d2254618591fdf9735752',
  'lib/internal/assert/myers_diff.js':
    '811f14c9c9f0a85b39cc2925dc351f9ce6d0ce0f4e0426802c72e5bf0d905ea6',
  'lib/internal/cluster/worker.js':
    'b2f541fa9db2bc0c4c182b9253383c5459aaac2bb4d19a7baa11df94ea5ee044',
  'lib/tls.js': 'e55394df74b790fe54c378cd05e2c45c161984948b8a0da05c1a0c1d2277839c',
  LICENSE: '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18',
};
const { vendored, sources, digest } = vendorReader(vendor, PINS, 'ADR-0574');

/** Whole files: the printed module's name, and the exact ids each may load. */
const WHOLE = {
  'internal-mime': ['lib/internal/mime.js', "require('internal/errors')"],
  'internal-diff': [
    'lib/internal/util/diff.js',
    "require('internal/assert/myers_diff')",
    "require('internal/validators')",
  ],
  'internal-cluster-worker': [
    'lib/internal/cluster/worker.js',
    "require('events')",
    "require('internal/util')",
  ],
  'internal-myers-diff': [
    'lib/internal/assert/myers_diff.js',
    "require('internal/errors')",
    "require('internal/util/colors')",
  ],
};
const parts = {};
for (const [name, [path, ...ids]] of Object.entries(WHOLE)) {
  const text = await vendored(path);
  if (JSON.stringify(loadsOf(text)) !== JSON.stringify(ids))
    throw new Error(`node-members anchor drift: ${path} loads ${loadsOf(text).join(', ')}`);
  parts[`./generated/${name}.js`] =
    `export default function (primordials, require) {\nconst module = {};\n${text}\nreturn module.exports;\n}`;
}
/** `lib/tls.js` from `unfqdn` to the end of `checkServerIdentity`: nothing else there runs without TLS. */
const tls = await vendored('lib/tls.js');
const from = tls.indexOf('function unfqdn(host) {');
const to = tls.indexOf('exports.createSecureContext = ');
if (from === -1 || to < from) throw new Error('node-members anchor drift: checkServerIdentity');
parts['./generated/tls.js'] =
  `export default function (primordials, codes, { isIP, canonicalizeIP }) {
const { ArrayIsArray, JSONParse, StringFromCharCode } = primordials;
const { ERR_TLS_CERT_ALTNAME_FORMAT, ERR_TLS_CERT_ALTNAME_INVALID } = codes;
const net = { isIP };
const exports = {};
${tls.slice(from, to)}
return exports;
}`;

/** What the file takes from the bundle (`builtins/node-members/index.ts` `host`), by the module it is imported from. */
const VALIDATORS = ['ERR_INVALID_ARG_TYPE', 'nodeError', 'validators'];
const HOST = {
  '@riftydev/io': [
    'NO_OWN_TLS',
    'NotImplementedError',
    'checkSecureContext',
    'deferTick',
    'loadBuiltin',
    'netHandles',
    'primordials',
  ],
  '@riftydev/io/internal': ['asyncContext', 'loopTime'],
  '../../internal/error-stack-hook.ts': ['errorSites'],
  acorn: ['Parser'],
  '../module-loader/async-context-rewrite.ts': ['installMark', 'markOf'],
  '../module-loader/coverage-edits.ts': ['coverage'],
  '../../internal/event-loop-keepalive.ts': ['loopHolds'],
  '../../internal/node-startup-options.ts': ['nodeStartupOptions'],
  '../../internal/node-validators.ts': VALIDATORS,
  '../internal/node-validators.ts': VALIDATORS,
  '../../repl/inspect.ts': ['inspect'],
  '../cpu-usage.ts': ['cpuUsage'],
  '../util.ts': ['deprecate'],
};
const { outputFiles, metafile } = await build({
  entryPoints: ['members.ts'],
  absWorkingDir: dirname(out),
  bundle: true,
  write: false,
  metafile: true,
  format: 'iife',
  globalName: 'file',
  target: 'es2022',
  // No `minifySyntax`: it drops `checkServerIdentity.name`.
  minifyWhitespace: true,
  legalComments: 'none',
  footer: { js: 'module.exports = file.members;\n//# sourceURL=node:members' },
  plugins: [
    {
      name: 'parts',
      setup(b) {
        b.onResolve({ filter: /.*/ }, ({ path }) =>
          path in parts || path in HOST ? { path, namespace: 'part' } : undefined,
        );
        b.onLoad({ filter: /.*/, namespace: 'part' }, ({ path }) => ({
          contents: parts[path] ?? `export const { ${HOST[path].join(', ')} } = host;`,
        }));
      },
    },
  ],
});
const inputs = Object.keys(metafile.inputs).filter((path) => !path.startsWith('part:'));
if (
  inputs.sort().join() !==
  '../../v8-coverage/collect.ts,../../v8-coverage/profiler.ts,../../v8-coverage/ranges.ts,../../v8-coverage/session.ts,call-sites.ts,cluster.ts,members.ts,process-members.ts,system-errors.ts,tls-classes.ts'
)
  throw new Error(`node-members.js would carry ${inputs.join(', ')}: add to HOST`);
const license = await vendored('LICENSE');
const sha = digest();
const dts = (body) =>
  `// Generated by tools/publishing/generate-node-members.mjs; do not edit.\n${body}`;
const files = {
  'node-members.js': `// Generated by tools/publishing/generate-node-members.mjs; do not edit. ADR-0640.\n// Node ${NODE} lib/internal/{mime,util/diff,assert/myers_diff,cluster/worker}.js, checkServerIdentity of lib/tls.js; sources sha256 ${sha}; esbuild ${esbuildVersion}. MIT, node.LICENSE.\n${LINK}\n${outputFiles[0].text}`,
  'asset-url.ts':
    dts(`/** The file beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const nodeMembersUrl = (): string => new URL('./node-members.js', import.meta.url).href;
`),
  'node.LICENSE': `${nodeLicensePart(license).trimEnd()}\n`,
  'sources.json': `${JSON.stringify({ node: NODE, esbuild: esbuildVersion, sha256: sha, sources }, null, 2)}\n`,
};
for (const [name, text] of Object.entries({
  'internal-mime': `export default function mime(primordials: object, require: (id: string) => unknown): {
  readonly MIMEParams: new () => object;
  readonly MIMEType: new (input: unknown) => object;
};
`,
  'internal-diff': `export default function diff(primordials: object, require: (id: string) => unknown): {
  readonly diff: (actual: unknown, expected: unknown) => unknown[];
};
`,
  'internal-myers-diff': `export default function myersDiff(primordials: object, require: (id: string) => unknown): object;
`,
  'internal-cluster-worker': `export default function worker(
  primordials: object,
  require: (id: string) => unknown,
): { readonly prototype: object };
`,
  tls: `export default function tls(
  primordials: object,
  codes: object,
  net: { isIP(value: unknown): number; canonicalizeIP(text: string): string | undefined },
): { readonly checkServerIdentity: (hostname: unknown, cert: unknown) => Error | undefined };
`,
}))
  files[`${name}.d.ts`] = dts(text);
await emit(mode, out, files, 'node-members', 'pnpm node-members:generate');
console.log(
  `node-members ${mode}: Node ${NODE}, ${Buffer.byteLength(files['node-members.js'])} bytes, ${sha}`,
);
