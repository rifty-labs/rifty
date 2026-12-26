// Node v24.16.0's `lib/internal/util/inspect.js` (vendored with events, pinned) → io
// `repl/generated/` (ADR-0580 conveyor): `inspect`, `format`, `formatWithOptions`, `getStringWidth`,
// `stripVTControlCharacters`. The file whole but for {@link OWN}: declarations a realm without V8's
// internals answers itself, cut out and read from `rifty/inspect` (`packages/io/src/repl/inspect.ts`).
// Of `internal/util` the statements read. Every other id is a binding. ICU's per-code-point column
// width (`internalBinding('icu').getStringWidth`) is read from live Node into `string-width.js`.
import { fileURLToPath } from 'node:url';
import { PINS, VENDOR } from './generate-node-events.mjs';
import { acorn, buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  nodeLicensePart,
  vendorReader,
} from './node-sources.mjs';

const ADR = 'ADR-0580 conveyor';
const LABEL = 'node-inspect';
const OUT = fileURLToPath(new URL('../../packages/io/src/repl/generated/', import.meta.url));

/** Top-level declarations of inspect.js that are rifty's. */
export const OWN = [
  // Node: the `/^[A-Z]…/` names of its own global object; a browser's has hundreds more.
  'builtInObjects',
  // Node reads a Map/Set iterator's or a weak collection's entries through V8.
  'formatIterator',
  'formatWeakMap',
  'formatWeakSet',
  // Node's loops until out of memory on a file directly in `node_modules` (ADR).
  'markNodeModules',
];
/** One read of a namespace's export: rifty's are accessors, V8's data properties. */
const NAMESPACE_READ = `output[i] = formatProperty(ctx, value, recurseTimes, keys[i],
                                 kObjectType);`;
/** A state JS cannot know is no `<pending>`: `getPromiseDetails` gives the words with it. */
const PENDING = "output = [ctx.stylize('<pending>', 'special')];";

/** ICU is there (`string-width.js`): what Node guesses widths by without it is dead text. */
const HAS_ICU = "internalBinding('config').hasIntl";
const NO_ICU = 'isZeroWidthCodePoint';

/** Every stack printed passes `shownStack`: the fatal report leaves rifty's frames out of it. */
const STACK_READ = 'function getStackString(ctx, error) {\n';
const RIFTY = ['exportDescriptor', 'shownStack'];

/** The upstream text without {@link OWN}, which it reads from `rifty/inspect`. */
export function withOwn(text) {
  const { body } = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script' });
  let out = text;
  const cut = new Set();
  for (const st of [...body].reverse()) {
    if (st.type === 'IfStatement' && text.slice(st.test.start, st.test.end) === HAS_ICU) {
      cut.add(HAS_ICU);
      out =
        out.slice(0, st.start) +
        out.slice(st.consequent.start, st.consequent.end) +
        out.slice(st.end);
      continue;
    }
    const name = st.id?.name ?? (st.declarations?.length === 1 && st.declarations[0].id.name);
    if (!OWN.includes(name) && name !== NO_ICU) continue;
    cut.add(name);
    out = out.slice(0, st.start) + out.slice(st.end);
  }
  const strict = "'use strict';\n";
  if (
    cut.size !== OWN.length + 2 ||
    !out.startsWith(strict) ||
    [NAMESPACE_READ, PENDING, STACK_READ, `  ${NO_ICU},\n`].some(
      (text) => out.split(text).length !== 2,
    )
  )
    throw new Error(`${LABEL} anchor drift: ${[...cut]}`);
  return out
    .replace(
      strict,
      `${strict}const { ${[...OWN, ...RIFTY].sort().join(', ')} } = require('rifty/inspect');\n`,
    )
    .replace(
      NAMESPACE_READ,
      'output[i] = formatProperty(ctx, value, recurseTimes, keys[i], kObjectType, exportDescriptor(value, keys[i]));',
    )
    .replace(`  ${NO_ICU},\n`, '')
    .replace(
      STACK_READ,
      `${STACK_READ}  return shownStack(nodeStackString(ctx, error), error);\n}\n\nfunction nodeStackString(ctx, error) {\n`,
    )
    .replace(PENDING, "output = [ctx.stylize(result, 'special')];");
}

const PRELUDE = {
  // Node's is a member of its `module.exports` literal.
  'internal/util':
    "const customInspectSymbol = primordials.SymbolFor('nodejs.util.inspect.custom');\n",
};
/** Upstream inputs outside the generated set (the bindings' contract). Anything else is drift. */
const EXPECTED = {
  bindings: {
    buffer: ['Buffer'],
    'internal/assert': [],
    'internal/bootstrap/realm': ['BuiltinModule'],
    'internal/errors': ['isStackOverflowError'],
    'internal/url': ['URL', 'pathToFileURL'],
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
    'rifty/inspect': [...OWN, ...RIFTY].sort(),
  },
  internalBindings: ['icu', 'types', 'util'],
  hostGlobals: ['Infinity', 'arguments', 'undefined'],
};

export async function buildNodeInspect(vendor = VENDOR, pins = PINS) {
  const { vendored, sources, digest } = vendorReader(vendor, pins, ADR);
  const set = await buildModuleSet({
    label: LABEL,
    roots: ['internal/util/inspect'],
    read: async (id) => {
      const text = await vendored(`lib/${id}.js`);
      return id === 'internal/util/inspect' ? withOwn(text) : text;
    },
    isWhole: (id) => id === 'internal/util/inspect',
    prelude: PRELUDE,
    expected: EXPECTED,
  });
  const license = await vendored('LICENSE');
  return {
    ...set,
    src: await printNamedLoader(LABEL, 'createNodeInspect', set),
    sources,
    sha: digest(),
    license: `${nodeLicensePart(license).trimEnd()}\n`,
  };
}

/**
 * ICU's column width of each code point as live Node v24.16.0 answers it: runs of one width, each
 * [code points since the last run's start, width].
 * Node's JS calls `icu.getStringWidth(str)` with its defaults (expandEmojiSequence): the width of a
 * string is the sum of its code points' (checked over random strings in the generator's test).
 */
export function codePointWidthRuns() {
  if (process.version !== NODE) throw new Error(`string-width: run on Node ${NODE}`);
  const icu = process.binding('icu');
  const runs = [];
  let start = 0;
  let previous = -1;
  for (let cp = 0; cp <= 0x10ffff; cp++) {
    const width = icu.getStringWidth(String.fromCodePoint(cp));
    if (width === previous) continue;
    runs.push(cp - start, width);
    start = cp;
    previous = width;
  }
  return runs;
}

const GENERATED = '// Generated by tools/publishing/generate-node-inspect.mjs; do not edit.';
const DTS = `${GENERATED}
/** Node's builtin \`require\` over the generated set: a module's exports by Node's id. */
export default function createNodeInspect(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
): (id: string) => Record<string, unknown>;
`;
const WIDTH_DTS = `${GENERATED}
/** [code points since the last run's start, width] pairs: a code point's ICU column width is its run's. */
export declare const CODE_POINT_WIDTH_RUNS: readonly number[];
`;

export async function generate(mode, { vendor = VENDOR, out = OUT, pins = PINS } = {}) {
  const built = await buildNodeInspect(vendor, pins);
  const files = {
    [`${LABEL}.js`]: `${GENERATED} ${ADR}.\n// Node ${NODE} lib/internal/util/inspect.js but ${OWN.join(', ')}; the statements read of lib/internal/util.js; sources sha256 ${built.sha}; esbuild ${esbuildVersion} keepNames. MIT, node.LICENSE.\n${built.src}`,
    [`${LABEL}.d.ts`]: DTS,
    'string-width.js': `${GENERATED} Node ${NODE} internalBinding('icu').getStringWidth per code point.\nexport const CODE_POINT_WIDTH_RUNS = [${codePointWidthRuns().join(',')}];\n`,
    'string-width.d.ts': WIDTH_DTS,
    'node.LICENSE': built.license,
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
  await emit(mode, out, files, LABEL, 'pnpm node-inspect:generate');
  return { built, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = cliMode(process.argv, 'generate-node-inspect.mjs', ADR);
  const { built, files } = await generate(mode);
  console.log(
    `${LABEL} ${mode}: Node ${NODE}, ${built.modules.length} modules, ${Buffer.byteLength(files[`${LABEL}.js`])} bytes, ${built.sha}`,
  );
}
