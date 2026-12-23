// Node v24.16.0's `internal/{assert,errors,validators}`, `internal/util` and `internal/util/inspect` (vendored with events,
// pinned) → io `internals/generated/`: the realm's one copy, bound by every generated set of
// the runtime (ADR-0580 conveyor). `internal/assert` and `internal/util/inspect` whole; of the others the
// statements that `node-internals.mjs` lists. ICU's per-code-point column width is read from live Node
// into `string-width.js`. Three factories: inspect loads with its first user, not with an emitter; `internal/util` keeps state of a process (the deprecations
// it has warned of), so a child process on a shared realm evaluates its own over the same errors.
import { fileURLToPath } from 'node:url';
import { PINS, VENDOR } from './generate-node-events.mjs';
import { CODES, INTERNALS } from './node-internals.mjs';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  nodeLicensePart,
  vendorReader,
} from './node-sources.mjs';

/** rifty lines after a module's own text, in its scope: the three answers only V8 has, the fatal report's stacks. */
const INSPECT_EPILOGUE = `
builtInObjects.clear();
ArrayPrototypeForEach(StringPrototypeSplit(internalBinding('util').nodeGlobals, ' '), (name) => builtInObjects.add(name));
const nodeFormatPromise = formatPromise;
formatPromise = (ctx, value, recurseTimes) =>
  getPromiseDetails(value) === undefined
    ? [ctx.stylize('<state unknown>', 'special')]
    : nodeFormatPromise(ctx, value, recurseTimes);
formatIterator = (braces, ctx) => formatWeakCollection(ctx);
formatWeakSet = formatWeakCollection;
formatWeakMap = formatWeakCollection;
// Node loops for ever on a frame of a file right in node_modules (\`/node_modules/a.js:1:1\`): no mark for it.
const nodeMarkNodeModules = markNodeModules;
markNodeModules = (ctx, line) => {
  const tail = RegExpPrototypeExec(/[\\\\/]node_modules[\\\\/](?:@[^\\\\/]*[\\\\/]?)?[^\\\\/]*$/, line);
  if (tail === null) return nodeMarkNodeModules(ctx, line);
  const at = tail.index + 1;
  return nodeMarkNodeModules(ctx, StringPrototypeSlice(line, 0, at)) + StringPrototypeSlice(line, at);
};
// The fatal report's: every stack printed during \`run\` is \`project(stack, error)\` (no rifty frames).
let projectStack = (stack) => stack;
const nodeGetStackString = getStackString;
getStackString = (ctx, error) => projectStack(nodeGetStackString(ctx, error), error);
module.exports.inspectWithStacks = (project, run) => {
  const outer = projectStack;
  projectStack = project;
  try {
    return run();
  } finally {
    projectStack = outer;
  }
};`;

const OUT = fileURLToPath(new URL('../../packages/io/src/internals/generated/', import.meta.url));
export const SETS = {
  'node-errors': {
    factory: 'createNodeErrors',
    prelude: {
      // ADR-0581 §3: the realm's one `kIsNodeError` in place of Node's module-local symbol, so the
      // realm stack hook prints Node's `Name [CODE]:` header.
      'internal/errors': "const { kIsNodeError } = require('rifty/io-errors');\n",
      'internal/validators': '',
    },
    expected: {
      bindings: {
        buffer: ['Buffer'],
        // `lazyInternalUtilInspect().inspect`/`.format`: read through a function.
        'internal/util/inspect': [],
        'internal/util/types': ['isArrayBufferView', 'isAsyncFunction', 'isRegExp'],
        'internal/v8/startup_snapshot': ['namespace'],
        'rifty/io-errors': ['kIsNodeError'],
        util: ['getSystemErrorName'],
      },
      internalBindings: ['uv'],
      hostGlobals: ['Infinity', 'undefined'],
    },
  },
  'node-util': {
    factory: 'createNodeUtil',
    prelude: {
      // Upstream names the first only as a key of `module.exports`; the second builds a pristine
      // RegExp in a new context.
      'internal/util':
        "const customInspectSymbol = primordials.SymbolFor('nodejs.util.inspect.custom');\nconst SideEffectFreeRegExpPrototypeSymbolReplace = primordials.RegExpPrototypeSymbolReplace;\n",
    },
    expected: {
      bindings: {
        'internal/assert': [],
        'internal/errors': [
          'codes',
          'isErrorStackTraceLimitWritable',
          'overrideStackTrace',
          'uvErrmapGet',
        ],
        'internal/process/warning': ['emitWarningSync'],
        'internal/validators': ['validateFunction', 'validateString'],
      },
      internalBindings: ['messaging', 'types'],
      hostGlobals: ['undefined'],
    },
  },
  'node-inspect': {
    factory: 'createNodeInspect',
    roots: ['internal/util/inspect'],
    prelude: {},
    epilogues: { 'internal/util/inspect': INSPECT_EPILOGUE },
    expected: {
      bindings: {
        buffer: ['Buffer'],
        'internal/assert': [],
        'internal/bootstrap/realm': ['BuiltinModule'],
        'internal/errors': ['isStackOverflowError'],
        'internal/url': ['URL', 'pathToFileURL'],
        'internal/util': ['customInspectSymbol', 'isError', 'join', 'removeColors'],
        'internal/util/types': [
          'isAnyArrayBuffer',
          'isArgumentsObject',
          'isArrayBuffer',
          'isAsyncFunction',
          'isBigIntObject',
          'isBooleanObject',
          'isBoxedPrimitive',
          'isDataView',
          'isDate',
          'isExternal',
          'isGeneratorFunction',
          'isMap',
          'isMapIterator',
          'isModuleNamespaceObject',
          'isNativeError',
          'isNumberObject',
          'isPromise',
          'isRegExp',
          'isSet',
          'isSetIterator',
          'isStringObject',
          'isTypedArray',
          'isWeakMap',
          'isWeakSet',
        ],
        'internal/validators': ['kValidateObjectAllowArray', 'validateObject', 'validateString'],
      },
      internalBindings: ['config', 'icu', 'util'],
      hostGlobals: ['Infinity', 'arguments', 'undefined'],
    },
  },
};

const OWN = {
  'node-errors': ['internal/assert', 'internal/errors', 'internal/validators'],
  'node-util': ['internal/util'],
  'node-inspect': ['internal/util/inspect'],
};
/**
 * ICU's column width of each code point as live Node v24.16.0 answers it, as [start, width] runs.
 * Node's JS calls `icu.getStringWidth(str)` with its defaults (expandEmojiSequence): the width of a
 * string is the sum of its code points' (checked over random strings in the generator's test).
 */
export function codePointWidthRuns() {
  if (process.version !== NODE) throw new Error(`string-width: run on Node ${NODE}`);
  const icu = process.binding('icu');
  const runs = [];
  let previous = -1;
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    const width = icu.getStringWidth(String.fromCodePoint(cp));
    if (width !== previous) runs.push(cp, width);
    previous = width;
  }
  return runs;
}

/** The runs as one base-36 list of `(start - previous start) * 3 + width`: 1.1 KB gzip, 2.6 as numbers. */
function packedWidthRuns() {
  const runs = codePointWidthRuns();
  const out = [];
  for (let i = 0; i < runs.length; i += 2)
    out.push(((runs[i] - (runs[i - 2] ?? 0)) * 3 + runs[i + 1]).toString(36));
  return out.join(' ');
}

export async function buildNodeInternals(vendor = VENDOR, pins = PINS) {
  const { vendored, sources, digest } = vendorReader(vendor, pins, 'ADR-0580');
  const sets = {};
  for (const [label, { factory, roots = [], prelude, epilogues, expected }] of Object.entries(
    SETS,
  )) {
    const set = await buildModuleSet({
      label,
      roots,
      read: (id) => vendored(`lib/${id}.js`),
      isWhole: (id) => roots.includes(id) || (id === 'internal/assert' && label === 'node-errors'),
      prelude,
      wants: Object.fromEntries(Object.keys(prelude).map((id) => [id, INTERNALS[id]])),
      needCodes: CODES,
      expected,
      ownInternals: OWN[label],
    });
    sets[label] = { ...set, src: await printNamedLoader(label, factory, set, epilogues) };
  }
  const license = await vendored('LICENSE');
  return {
    sets,
    sources,
    sha: digest(),
    license: `${nodeLicensePart(license).trimEnd()}\n`,
  };
}

const dts = (factory) => `// Generated by tools/publishing/generate-node-internals.mjs; do not edit.
export declare const PRIMORDIALS: readonly string[];
export declare const BINDINGS: readonly string[];
export declare const INTERNAL_BINDINGS: readonly string[];
/** Node's builtin \`require\` over the generated set: a module's exports by Node's id. */
export default function ${factory}(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
): (id: string) => unknown;
`;

export async function generate(mode, { vendor = VENDOR, out = OUT, pins = PINS } = {}) {
  const built = await buildNodeInternals(vendor, pins);
  const files = { 'node.LICENSE': built.license };
  for (const [label, set] of Object.entries(built.sets)) {
    const what = set.modules.map((m) => `lib/${m.id}.js ${m.kind}`).join(', ');
    files[`${label}.js`] =
      `// Generated by tools/publishing/generate-node-internals.mjs; do not edit.\n// Node ${NODE} ${what}; sources sha256 ${built.sha}; esbuild ${esbuildVersion} keepNames. MIT, node.LICENSE.\n${set.src}`;
    files[`${label}.d.ts`] = dts(SETS[label].factory);
  }
  files['string-width.js'] =
    `// Generated by tools/publishing/generate-node-internals.mjs; do not edit. Node ${NODE} internalBinding('icu').getStringWidth per code point.\nexport const CODE_POINT_WIDTH_RUNS =\n  '${packedWidthRuns()}';\n`;
  files['string-width.d.ts'] =
    '// Generated by tools/publishing/generate-node-internals.mjs; do not edit.\n/** Runs of code points of one ICU column width, ascending, base 36: (start - previous start) * 3 + width. */\nexport declare const CODE_POINT_WIDTH_RUNS: string;\n';
  files['sources.json'] = `${JSON.stringify(
    {
      node: NODE,
      esbuild: esbuildVersion,
      sha256: built.sha,
      sources: built.sources,
      sets: Object.fromEntries(
        Object.entries(built.sets).map(([label, { modules, found, primordials }]) => [
          label,
          {
            modules: Object.fromEntries(modules.map((m) => [m.id, m.kind])),
            ...found,
            primordials,
          },
        ]),
      ),
    },
    null,
    2,
  )}\n`;
  await emit(mode, out, files, 'node-internals', 'pnpm node-internals:generate');
  return { built, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = cliMode(process.argv, 'generate-node-internals.mjs', 'ADR-0580');
  const { built, files } = await generate(mode);
  console.log(
    `node-internals ${mode}: Node ${NODE}, ${Object.keys(built.sets)
      .map((label) => `${label}.js ${Buffer.byteLength(files[`${label}.js`])} bytes`)
      .join(', ')}, ${built.sha}`,
  );
}
