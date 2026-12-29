// ADR-0574: Node v24.16.0's legacy `url` and `querystring` (vendored, pinned) → runtime-js
// `builtins/url-legacy/generated/`. Upstream text is not edited: each module runs in its CJS
// wrapper; `require`/`internalBinding` ids and `primordials` names are checked against the
// bindings (`builtins/url-legacy/bindings.ts`); `internal/url` contributes only its protocol sets.
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  loadsOf,
  nodeLicensePart,
  primordialHeaders,
  vendorReader,
} from './node-sources.mjs';

const mode = cliMode(process.argv, 'generate-url-legacy.mjs', 'ADR-0574');

const vendor = fileURLToPath(new URL('./node-url-legacy/vendor/', import.meta.url));
const out = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/url-legacy/generated/', import.meta.url),
);
const PINS = {
  'lib/url.js': '0a53e0c4e8bfb5946380577bf9d5ae9c227ad54ae738f5bd5e4a5e8682921f38',
  'lib/querystring.js': '513ace4440c97fcaf3da958598be85f136eb044c6045b06dcac945395c4a7b56',
  'lib/internal/querystring.js': '92d0cbd561d7cce93936b083d56d2a41063d177f3aa6772ae2c1871f160163d1',
  'lib/internal/constants.js': '8c4c12bb17f4b106760be5fe77e8d7febc9b104d9dcd97402c332f64d6619440',
  'lib/internal/url.js': '35896c160c4b0b8b8b47c4382c13d475350d26554e2f403c224e2b0e99e984a7',
  LICENSE: '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18',
};
/** Module → the exact ids it may load; anything else is drift (a new upstream input). */
const IMPORTS = {
  'internal/constants': [],
  'internal/querystring': ["require('internal/errors')"],
  querystring: ["require('buffer')", "require('internal/querystring')"],
  url: [
    "internalBinding('encoding_binding')",
    "internalBinding('url')",
    "internalBinding('url_pattern')",
    "internalBinding('util')",
    "require('internal/constants')",
    "require('internal/errors')",
    "require('internal/querystring')",
    "require('internal/url')",
    "require('internal/util')",
    "require('internal/validators')",
    "require('querystring')",
  ],
};
/** `primordials` they may take (bindings.ts gives `querystring` its own). */
const PRIMORDIALS = new Set([
  'Array',
  'ArrayIsArray',
  'ArrayPrototypeJoin',
  'Boolean',
  'Int8Array',
  'MathAbs',
  'NumberIsFinite',
  'NumberPrototypeToString',
  'ObjectAssign',
  'ObjectKeys',
  'SafeSet',
  'String',
  'StringPrototypeAt',
  'StringPrototypeCharCodeAt',
  'StringPrototypeIndexOf',
  'StringPrototypeReplaceAll',
  'StringPrototypeSlice',
  'StringPrototypeToUpperCase',
  'decodeURIComponent',
]);

const { vendored, sources, digest } = vendorReader(vendor, PINS, 'ADR-0574');
function checked(id, text) {
  const ids = loadsOf(text);
  if (JSON.stringify(ids) !== JSON.stringify(IMPORTS[id]))
    throw new Error(`url-legacy anchor drift: ${id} loads ${ids.join(', ')}`);
  for (const names of primordialHeaders(text))
    for (const name of names)
      if (!PRIMORDIALS.has(name)) throw new Error(`url-legacy primordial drift: ${id} ${name}`);
  return text;
}
function once(text, pattern, what) {
  const found = text.match(pattern);
  if (found === null || text.split(found[0]).length !== 2)
    throw new Error(`url-legacy anchor drift: ${what}`);
  return found[0];
}

const internalUrl = await vendored('lib/internal/url.js');
const sets = ['unsafeProtocol', 'hostlessProtocol', 'slashedProtocol'].map((name) =>
  once(internalUrl, new RegExp(`^const ${name} = new SafeSet\\(\\[[^\\]]*\\]\\);$`, 'm'), name)
    // Filled one by one: Node made them before a program could replace the iterator of an array.
    .replace(/\(\[([^\]]*)\]\);$/, (_, items) =>
      ['();', ...items.match(/'[^']*'/g).map((item) => `${name}.add(${item});`)].join('\n'),
    ),
);
/** `wanted` of `modules`, each in its CJS wrapper; what is not among them comes from `bind`. */
async function compile(name, modules, params, result, options) {
  // Tables too take no iterator: a file is opened after a program may have replaced it.
  const body = modules
    .map(
      ([id, text]) =>
        `loaded[${JSON.stringify(id)}] = run(function (exports, require, module) {\n${text.replaceAll('new Int8Array([', 'int8Array([')}\n});`,
    )
    .join('\n');
  const { code } = await transform(
    `export default function ${name}(${params}) {
const loaded = { __proto__: null };
const load = (id) => (id in loaded ? loaded[id] : bind(id));
const run = (body) => { const module = { exports: {} }; body(module.exports, load, module); return module.exports; };
const int8Array = (list) => { const table = new primordials.Int8Array(list.length); for (let i = 0; i < list.length; i++) table[i] = list[i]; return table; };
${body}
return ${result};
}`,
    { format: 'esm', target: 'es2022', legalComments: 'none', ...options },
  );
  return code;
}
const internalQuerystring = [
  'internal/querystring',
  checked('internal/querystring', await vendored('lib/internal/querystring.js')),
];
const constants = [
  'internal/constants',
  checked('internal/constants', await vendored('lib/internal/constants.js')),
];
const querystring = await compile(
  'createQuerystring',
  [
    internalQuerystring,
    ['querystring', checked('querystring', await vendored('lib/querystring.js'))],
  ],
  'primordials, bind',
  'loaded.querystring',
  { minify: true, keepNames: true },
);
const url = checked('url', await vendored('lib/url.js'));
// The class is the bundle's (`url.ts`): `new Url()` alone reads no file.
const constructor = once(url, /^function Url\(\) \{\n(?: {2}this\.\w+ = null;\n)+\}$/m, 'Url');
// Its methods go apart, not on the class: a program may have frozen or patched the prototype by now.
const methods = /^Url\.prototype\.(\w+) = function \1\(/gm;
if (url.match(methods)?.length !== 5) throw new Error('url-legacy anchor drift: methods of Url');
const libUrl = await compile(
  'createLegacyUrl',
  [
    constants,
    internalQuerystring,
    [
      'internal/url',
      `'use strict';\nconst { SafeSet } = primordials;\n${sets.join('\n')}\nmodule.exports = { ...bind('internal/url'), unsafeProtocol, hostlessProtocol, slashedProtocol };\n`,
    ],
    ['url', url.replace(constructor, '').replace(methods, 'methods.$1 = function $1(')],
  ],
  'primordials, internalBinding, bind, process, Url, methods',
  'loaded.url',
  // `node-members.js` keeps the names, without a program's `Object.defineProperty`.
  { minifyWhitespace: true },
);
const license = await vendored('LICENSE');
const nodeLicense = nodeLicensePart(license);
const ada = once(
  license,
  /^- ada, located at deps\/ada, is licensed as follows:\n {2}"""[\s\S]*?\n {2}"""$/m,
  'ada license',
);
const sha = digest();
const files = {
  'querystring.js': `// Generated by tools/publishing/generate-url-legacy.mjs; do not edit. ADR-0574.\n// Node ${NODE} lib/querystring.js, lib/internal/querystring.js; sources sha256 ${sha}; esbuild ${esbuildVersion}. MIT, node.LICENSE.\n${querystring}`,
  'lib-url.js': `// Generated by tools/publishing/generate-url-legacy.mjs; do not edit. ADR-0574. Inside \`node-members.js\` (ADR-0640).\n// Node ${NODE} lib/url.js without its class \`Url\`, lib/internal/{querystring,constants}.js, internal/url protocol sets; sources sha256 ${sha}; esbuild ${esbuildVersion}. MIT, node.LICENSE.\n${libUrl}`,
  'node.LICENSE': `${nodeLicense.trimEnd()}\n\n${ada}\n`,
  'sources.json': `${JSON.stringify({ node: NODE, esbuild: esbuildVersion, sha256: sha, sources }, null, 2)}\n`,
};
await emit(mode, out, files, 'url-legacy', 'pnpm url-legacy:generate');
console.log(
  `url-legacy ${mode}: Node ${NODE}, ${Buffer.byteLength(files['querystring.js'] + files['lib-url.js'])} bytes, ${sha}`,
);
