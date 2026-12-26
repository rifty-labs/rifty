// Node v24.16.0's source map support (vendored, pinned) → runtime-js `source-maps/generated/` as one
// on-demand file (ADR-0670; the conveyor of ADR-0574/0580, the file of ADR-0640). Whole and unedited:
// `internal/source_map/{source_map,source_map_cache,source_map_cache_map,prepare_stack_trace}`.
// Selected: `internal/util`. Every other id is a binding, in `packages/runtime-js/src/source-maps/
// node-source-map.ts`, printed after them: a start carries neither. `node-source-map.js` puts in
// `module.exports` what rifty calls, over `host` (`loadScript`).
import { fileURLToPath } from 'node:url';
import { build as esbuild, transform } from 'esbuild';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  nodeLicensePart,
  vendorReader,
} from './node-sources.mjs';
import { LINK } from './third-party-notices.mjs';

const ADR = 'ADR-0670';
export const VENDOR = fileURLToPath(new URL('./node-source-map/vendor/', import.meta.url));
export const OUT = fileURLToPath(
  new URL('../../packages/runtime-js/src/source-maps/generated/', import.meta.url),
);
const GLUE = fileURLToPath(
  new URL('../../packages/runtime-js/src/source-maps/node-source-map.ts', import.meta.url),
);
export const PINS = {
  'lib/internal/source_map/source_map.js':
    '57c3648e131d6316ccca3a57782d3728f45e8dc60d6bb605ab1a6908c63eb6aa',
  'lib/internal/source_map/source_map_cache.js':
    'f6a6823663845852670293f788fab72e8f216534525756ecee28aee330998767',
  'lib/internal/source_map/source_map_cache_map.js':
    '56ed03526bdeed4f88fd84a14edb0c005a29bc4b4616e5596414b535a5926272',
  'lib/internal/source_map/prepare_stack_trace.js':
    '46800a6363f67f766445e6bdacbde9774dec32c429da868b55a7c4398709e41c',
  'lib/internal/util.js': 'a6a3fed1d2de1050cb8b119a2d792246e37abdea4099d90d6994d894f506c429',
  LICENSE: '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18',
};
/** Upstream inputs outside the generated set (the bindings' contract). Anything else is drift. */
const EXPECTED = {
  bindings: {
    buffer: ['Buffer'],
    fs: ['readFileSync'],
    'internal/errors': ['defaultPrepareStackTrace', 'kIsNodeError', 'setInternalPrepareStackTrace'],
    'internal/modules/helpers': ['normalizeReferrerURL'],
    'internal/url': ['URL', 'URLParse', 'fileURLToPath', 'pathToFileURL'],
    'internal/util/debuglog': ['debuglog'],
    'internal/util/inspect': ['getStringWidth'],
    'internal/validators': ['validateBoolean', 'validateObject'],
    path: ['isAbsolute'],
  },
  internalBindings: ['errors', 'util'],
  hostGlobals: ['undefined'],
};

/** `source_map.js`'s own notices: V8's (2013) and Blink's (2012), BSD-3-Clause, in Node's words. */
function sourceMapNotices(text) {
  const [, v8] = /^(\/\/ Copyright 2013 the V8 project[\s\S]*?SUCH DAMAGE\.)\n/m.exec(text) ?? [];
  const [, blink] =
    /^\/\*\n( \* Copyright \(C\) 2012 Google Inc\.[\s\S]*?SUCH DAMAGE\.)\n \*\/$/m.exec(text) ?? [];
  if (!v8 || !blink) throw new Error('node-source-map anchor drift: the notices of source_map.js');
  const plain = (notice, lead) =>
    notice
      .split('\n')
      .map((line) => line.replace(lead, ''))
      .join('\n');
  return [plain(v8, /^\/\/ ?/), plain(blink, /^ \* ?/)]
    .map(
      (notice) =>
        `\nlib/internal/source_map/source_map.js carries this notice:\n\n"""\n${notice}\n"""\n`,
    )
    .join('');
}

async function build() {
  const { vendored, sources, digest } = vendorReader(VENDOR, PINS, ADR);
  const set = await buildModuleSet({
    label: 'node-source-map',
    roots: ['internal/source_map/source_map_cache'],
    read: (id) => vendored(`lib/${id}.js`),
    isWhole: (id) => id.startsWith('internal/source_map/'),
    prelude: { 'internal/util': '' },
    expected: EXPECTED,
    // The stack hook's own members: no error class or code is read.
    ownInternals: ['internal/errors'],
  });
  const license = await vendored('LICENSE');
  const loader = await printNamedLoader('node-source-map', 'createNodeSourceMap', set);
  const body = loader.split(/^export \{[^}]*createNodeSourceMap as default[^}]*\};\n/m);
  if (body.length !== 2) throw new Error('node-source-map anchor drift: the exports');
  const { outputFiles } = await esbuild({
    entryPoints: [GLUE],
    bundle: true,
    write: false,
    format: 'iife',
    globalName: 'glue',
    target: 'es2022',
    // `acorn` and the runtime come from the host: an import of a value here is an error.
    packages: 'external',
    logLevel: 'error',
  });
  const { code } = await transform(
    // `Object`, what esbuild prints of: the runtime's, taken before a program's globals.
    `'use strict';const { Object } = host;${body.join('')}${outputFiles[0].text}module.exports = glue.openSourceMaps(createNodeSourceMap, host);`,
    { minifyWhitespace: true, legalComments: 'none', target: 'es2022' },
  );
  if (/\b__require\b/.test(code)) throw new Error('node-source-map.ts imports a value');
  return {
    ...set,
    code,
    sha: digest(),
    sources,
    license: `${nodeLicensePart(license).trimEnd()}\n${sourceMapNotices(await vendored('lib/internal/source_map/source_map.js'))}`,
  };
}

const ASSET_URL = `// Generated by tools/publishing/generate-node-source-map.mjs; do not edit. ${ADR}.
/** The file beside this module, or beside the bundle's file that holds it; Vite and webpack emit it. */
export const sourceMapAssetUrl = (): string =>
  new URL('./node-source-map.js', import.meta.url).href;
`;

export async function generate(mode, { out = OUT } = {}) {
  const built = await build();
  const files = {
    'node-source-map.js': `// Node ${NODE} lib/internal/source_map/*.js whole, lib/internal/util.js statements read, rifty's packages/runtime-js/src/source-maps/node-source-map.ts; sources sha256 ${built.sha}; esbuild ${esbuildVersion} keepNames. MIT AND BSD-3-Clause, LICENSE. ${ADR}.\n${LINK}\n${built.code}`,
    'asset-url.ts': ASSET_URL,
    LICENSE: built.license,
    'sources.json': `${JSON.stringify(
      {
        node: NODE,
        esbuild: esbuildVersion,
        sha256: built.sha,
        sources: built.sources,
        modules: Object.fromEntries(built.modules.map((m) => [m.id, m.kind])),
        ...built.found,
        primordials: built.primordials,
      },
      null,
      2,
    )}\n`,
  };
  await emit(mode, out, files, 'node-source-map', 'pnpm node-source-map:generate');
  return `node-source-map ${mode}: Node ${NODE}, ${Buffer.byteLength(files['node-source-map.js'])} bytes, ${built.sha}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  console.log(await generate(cliMode(process.argv, 'generate-node-source-map.mjs', ADR)));
