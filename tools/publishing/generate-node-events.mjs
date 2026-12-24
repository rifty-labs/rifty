// Node v24.16.0's `lib/events.js` and `AsyncLocalStorage`/`AsyncResource` (vendored, pinned) → io
// `events/generated/`
// (ADR-0580; the conveyor of ADR-0574/0575). Whole and unedited: `events`,
// `internal/events/abort_listener`, `internal/async_context_frame`,
// `internal/async_local_storage/async_context_frame`, `internal/fixed_queue`, `internal/events/symbols`,
// `internal/assert`. Selected (the statements read, unedited): `async_hooks`, `internal/{errors,validators,util,
// util/inspect}`. Every other id is a binding (`packages/io/src/events/bindings.ts`). Printed by the
// pinned esbuild with `keepNames` and no minify (ADR-0580): a consumer's minifier then renames
// identifiers but every function keeps Node's `name` (`__name`), and the output stays an AST-equal
// print of the vendored text (`tools/checks/node-events-generator.test.ts`).
import { fileURLToPath } from 'node:url';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  nodeLicensePart,
  vendorReader,
} from './node-sources.mjs';

const ADR = 'backlog runtime-js/events-static-surface';
export const VENDOR = fileURLToPath(new URL('./node-events/vendor/', import.meta.url));
const OUT = fileURLToPath(new URL('../../packages/io/src/events/generated/', import.meta.url));
export const PINS = {
  'lib/async_hooks.js': 'fa88748e8443544189029826955f0cdb7386473a0b7191956d7529a22457dff7',
  'lib/internal/async_context_frame.js':
    '7860efa14c0ef1e0ca7a230b4c52b91a79cf186ab6b9816d8c38665fd55a27cf',
  'lib/internal/async_local_storage/async_context_frame.js':
    '6786d7c61fd97c37405744413c7e0f605cafb33627f6b76b592840f1d2422764',
  'lib/events.js': '113b0cd4b1c81c909022c572525ae844136a746dd26e2b7e4a3161841e744281',
  'lib/internal/assert.js': '03940c9b646255b631d3a95cf2a9ad156d587db8b0ac223d1a87f3fd5531a807',
  'lib/internal/errors.js': '3aec99056e74bbe3d64e89b05bda6ca49e56c9a5b5b2a5a75f2a5b67f42c1ca1',
  'lib/internal/events/abort_listener.js':
    '349abf5f54373518279092b802faa3ce9687d1e63cf81255290406c4a1c0302e',
  'lib/internal/events/symbols.js':
    'eff49f22c59c0d97da42fe6834dcc8a482b4892b701185baed81050270e441e3',
  'lib/internal/fixed_queue.js': '7835f56dd55679da79eb676af0daa57fd23a87e811a2fce709965a83311bb74c',
  'lib/internal/util.js': 'a6a3fed1d2de1050cb8b119a2d792246e37abdea4099d90d6994d894f506c429',
  'lib/internal/util/inspect.js':
    '4df57a8b8c0a2db3fdd448a3fc8452ec1e93362287ff1cb1f573880b8d4e3b37',
  'lib/internal/validators.js': 'b01b3b0ce9919f157ec0b193bb2cf72ccb1a708cc8c3786acff8afb1287a4f46',
  LICENSE: '4573185d56580da2b890ba34a85a409257640f1c5632eade4300137266194d18',
};
export const WHOLE = new Set([
  'events',
  'internal/assert',
  'internal/async_context_frame',
  'internal/async_local_storage/async_context_frame',
  'internal/events/abort_listener',
  'internal/events/symbols',
  'internal/fixed_queue',
]);
/** Selected modules → names their selection reads from a binding instead of an upstream statement. */
export const PRELUDE = {
  // `AsyncResource` only: `createHook` and the ids need V8's async hooks.
  async_hooks: '',
  // ADR-0581 §3: the realm's one `kIsNodeError` (`@riftydev/io/errors`) in place of Node's
  // module-local `Symbol('kIsNodeError')`, so the realm stack hook prints Node's `Name [CODE]:`
  // header: the prelude supplies the name, the slicer then takes no upstream declaration of it.
  'internal/errors': "const { kIsNodeError } = require('rifty/io-errors');\n",
  'internal/validators': '',
  'internal/util': '',
  // inspect.js defines Node's `inspect`/`format`; here rifty's (`util`), only `identicalSequenceRange` is Node's text.
  'internal/util/inspect': "const { inspect, format } = require('util');\n",
};
/**
 * rifty lines run after a module's own text, in its scope (`loaderSource` epilogues): a module-local
 * value io needs by identity, onto the module record only (`require(id)` keeps Node's exports).
 * `kShapeMode`: `retireEventEmitterListeners` resets Node's own symbol, never a guest's
 * `Symbol('shapeMode')` (PR #482 review round 2, nit 1).
 */
export const EPILOGUES = {
  events: 'module.internals = { __proto__: null, kShapeMode };',
};
/**
 * Classes a guest calls by name: V8's "Class constructor X cannot be invoked without 'new'" prints
 * the source name, which a consumer's minifier drops. Printed as a property of an object literal,
 * the name is inferred and survives it; the class body stays the printed one.
 */
const PUBLIC_CLASSES = ['AsyncResource', 'AsyncLocalStorage'];
function inferClassNames(src) {
  let out = src;
  for (const name of PUBLIC_CLASSES) {
    const form = new RegExp(
      `\\n( +)class ${name} \\{\\n +static \\{\\n +__name\\(this, "${name}"\\);\\n +\\}([^]*?)\\n\\1\\}\\n`,
    );
    if (!form.test(out)) throw new Error(`node-events: no printed class ${name}`);
    out = out.replace(
      form,
      (_, pad, body) => `\n${pad}const { ${name} } = { ${name}: class {${body}\n${pad}} };\n`,
    );
  }
  return out;
}
/** Upstream inputs outside the generated set (the bindings' contract). Anything else is drift. */
const EXPECTED = {
  bindings: {
    buffer: ['Buffer'],
    'internal/async_hooks': ['symbols'],
    'internal/event_target': ['isEventTarget', 'kEvents', 'kResistStopPropagation'],
    'internal/options': ['getOptionValue'],
    'internal/process/task_queues': ['queueMicrotask'],
    'internal/process/warning': ['emitWarningSync'],
    'internal/v8/startup_snapshot': ['namespace'],
    'rifty/io-errors': ['kIsNodeError'],
    util: ['format', 'inspect'],
  },
  internalBindings: ['async_context_frame'],
  hostGlobals: ['Infinity', 'arguments', 'undefined'],
};

export async function buildNodeEvents(vendor = VENDOR, pins = PINS) {
  const { vendored, sources, digest } = vendorReader(vendor, pins, ADR);
  const set = await buildModuleSet({
    label: 'node-events',
    roots: ['events', 'internal/async_local_storage/async_context_frame'],
    read: (id) => vendored(`lib/${id}.js`),
    isWhole: (id) => WHOLE.has(id),
    prelude: PRELUDE,
    expected: EXPECTED,
  });
  const license = await vendored('LICENSE');
  return {
    ...set,
    src: inferClassNames(await printNamedLoader('node-events', 'createNodeEvents', set, EPILOGUES)),
    sha: digest(),
    sources,
    license: `${nodeLicensePart(license).trimEnd()}\n`,
  };
}

const DTS = `// Generated by tools/publishing/generate-node-events.mjs; do not edit.
export declare const PRIMORDIALS: readonly string[];
export declare const BINDINGS: readonly string[];
export declare const INTERNAL_BINDINGS: readonly string[];
/** Node's builtin \`require\` over the generated set: a module's exports by Node's id. */
export default function createNodeEvents(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
): ((id: string) => unknown) & {
  /** A loaded module's record; \`internals\` holds what its declared epilogue left (\`EPILOGUES\`). */
  readonly moduleOf: (id: string) => { readonly internals?: Readonly<Record<string, unknown>> };
};
`;

export async function generate(mode, { vendor = VENDOR, out = OUT, pins = PINS } = {}) {
  const built = await buildNodeEvents(vendor, pins);
  const files = {
    'node-events.js': `// Generated by tools/publishing/generate-node-events.mjs; do not edit. ${ADR}.\n// Node ${NODE} lib/events.js, lib/internal/{assert,async_context_frame,async_local_storage/async_context_frame,events/abort_listener,events/symbols,fixed_queue}.js whole; lib/async_hooks.js, lib/internal/{errors,validators,util,util/inspect}.js statements read; sources sha256 ${built.sha}; esbuild ${esbuildVersion} keepNames. MIT, node.LICENSE.\n${built.src}`,
    'node-events.d.ts': DTS,
    'node.LICENSE': built.license,
    'sources.json': `${JSON.stringify(
      {
        node: NODE,
        esbuild: esbuildVersion,
        sha256: built.sha,
        sources: built.sources,
        modules: Object.fromEntries(built.modules.map((m) => [m.id, m.kind])),
        ...built.found,
        epilogues: EPILOGUES,
        primordials: built.primordials,
      },
      null,
      2,
    )}\n`,
  };
  await emit(mode, out, files, 'node-events', 'pnpm node-events:generate');
  return { built, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = cliMode(process.argv, 'generate-node-events.mjs', ADR);
  const { built, files } = await generate(mode);
  console.log(
    `node-events ${mode}: Node ${NODE}, ${built.modules.length} modules, ${Buffer.byteLength(files['node-events.js'])} bytes, ${built.sha}`,
  );
}
