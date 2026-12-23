// Node v24.16.0's `node:readline` (vendored, pinned) → runtime-js `builtins/readline/generated/`
// (ADR-0580 conveyor). Whole and unedited: `readline`, `readline/promises`, `internal/readline/*`,
// `internal/repl/history`. Selected (the statements read): `internal/util/inspect` —
// `getStringWidth`/`stripVTControlCharacters` are Node's text, `inspect`/`format` rifty's `util`. Every other
// id is a binding (`packages/runtime-js/src/builtins/readline.ts`; `internal/{errors,util,validators}`
// the realm's one copy, `generate-node-internals.mjs`). ICU's per-code-point column width
// (`internalBinding('icu').getStringWidth`) is read from live Node v24.16.0 into `string-width.js`.
import { fileURLToPath } from 'node:url';
import { PINS as EVENTS_PINS, VENDOR as EVENTS_VENDOR, PRELUDE } from './generate-node-events.mjs';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import {
  NODE,
  cliMode,
  emit,
  esbuildVersion,
  nodeLicensePart,
  vendorReader,
} from './node-sources.mjs';

const ADR = 'ADR-0580 conveyor; epic honest-npm-and-pnpm (readline prompts)';
export const VENDOR = fileURLToPath(new URL('./node-readline/vendor/', import.meta.url));
const OUT = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/readline/generated/', import.meta.url),
);
export const PINS = {
  'lib/readline.js': '9a316ea2f324340976c4ad23b3e08053a76867ba8fbcf20537497b07fa3a1cea',
  'lib/readline/promises.js': '76e9099cebd75a18992a0fef6f2a7f359a347aa2bfdb525739fdfe06f5db1eff',
  'lib/internal/readline/interface.js':
    'd10af47bb8d1393c6fb1de3a3faa253ffb7f7ee8ec1c36e697eccff607d778e5',
  'lib/internal/readline/utils.js':
    'a0b8b7cb13da3df61bade053aebdd15d031ca8767399f726f047bcb5692d0faf',
  'lib/internal/readline/callbacks.js':
    'af9b691f147976bca019361b7be1095c7ef8c059353cd948e518327f2b3d6f8f',
  'lib/internal/readline/emitKeypressEvents.js':
    'a4e22146ea0a66703c8f9d1861f3fe6e860adc06fb5cfb40919d0c002cba974b',
  'lib/internal/readline/promises.js':
    '8ebe49629da7f7aca5f61754729ecb8f1dcf6b5860c67e83a93807afcccdfd79',
  'lib/internal/repl/history.js':
    '6e5b6731fa59382c180129644552ffc54640861da5a4cafe268d688ca465abd1',
};
export const WHOLE = new Set([
  'readline',
  'readline/promises',
  'internal/readline/interface',
  'internal/readline/utils',
  'internal/readline/callbacks',
  'internal/readline/emitKeypressEvents',
  'internal/readline/promises',
  'internal/repl/history',
]);
const OWN = (id) => id.startsWith('readline') || /^internal\/(readline|repl)\//.test(id);
/** Upstream inputs outside the generated set (the bindings' contract). Anything else is drift. */
const EXPECTED = {
  bindings: {
    events: ['on', 'prototype'],
    fs: ['promises', 'write'],
    'internal/errors': ['AbortError', 'codes'],
    'internal/events/abort_listener': ['addAbortListener'],
    'internal/events/symbols': ['kFirstEventParam'],
    'internal/process/permission': ['has', 'isEnabled'],
    'internal/streams/utils': ['isWritable'],
    'internal/util': ['assignFunctionName', 'kEmptyObject', 'promisify'],
    'internal/util/debuglog': ['debuglog'],
    'internal/validators': [
      'kValidateObjectAllowArray',
      'validateAbortSignal',
      'validateArray',
      'validateBoolean',
      'validateFunction',
      'validateInteger',
      'validateNumber',
      'validateObject',
      'validateString',
      'validateUint32',
    ],
    os: ['homedir'],
    path: ['join'],
    string_decoder: ['StringDecoder'],
    timers: ['clearTimeout', 'setTimeout'],
    util: ['format', 'inspect'],
  },
  internalBindings: ['config', 'icu'],
  hostGlobals: ['Infinity', 'undefined'],
};

export async function buildNodeReadline(vendor = VENDOR, pins = PINS) {
  const own = vendorReader(vendor, pins, ADR);
  const common = vendorReader(EVENTS_VENDOR, EVENTS_PINS, ADR);
  const set = await buildModuleSet({
    label: 'node-readline',
    roots: ['readline', 'readline/promises'],
    read: (id) => (OWN(id) ? own : common).vendored(`lib/${id}.js`),
    isWhole: (id) => WHOLE.has(id),
    // `wants`: inspect's own text for these two; `inspect`/`format` stay rifty's (events' prelude).
    prelude: PRELUDE,
    // `format`: errors reads it lazily (`lazyInternalUtilInspect().format`), out of the slicer's sight.
    wants: { 'internal/util/inspect': ['format', 'getStringWidth', 'stripVTControlCharacters'] },
    expected: EXPECTED,
  });
  const license = await common.vendored('LICENSE');
  return {
    ...set,
    src: await printNamedLoader('node-readline', 'createNodeReadline', set),
    sha: own.digest(),
    sources: { ...own.sources, ...common.sources },
    license: `${nodeLicensePart(license).trimEnd()}\n`,
  };
}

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

const DTS = `// Generated by tools/publishing/generate-node-readline.mjs; do not edit.
/** Node's builtin \`require\` over the generated set: a module's exports by Node's id. */
export default function createNodeReadline(
  primordials: Readonly<Record<string, unknown>>,
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: object,
): (id: string) => Record<string, unknown>;
`;
const WIDTH_DTS = `// Generated by tools/publishing/generate-node-readline.mjs; do not edit.
/** [start, width] pairs, ascending: a code point's ICU column width is its run's. */
export declare const CODE_POINT_WIDTH_RUNS: readonly number[];
`;

export async function generate(mode, { vendor = VENDOR, out = OUT, pins = PINS } = {}) {
  const built = await buildNodeReadline(vendor, pins);
  const files = {
    'node-readline.js': `// Generated by tools/publishing/generate-node-readline.mjs; do not edit. ${ADR}.\n// Node ${NODE} lib/readline.js, lib/readline/promises.js, lib/internal/{readline/*,repl/history}.js whole; lib/internal/util/inspect.js statements read; sources sha256 ${built.sha}; esbuild ${esbuildVersion} keepNames. MIT, node.LICENSE.\n${built.src}`,
    'node-readline.d.ts': DTS,
    'string-width.js': `// Generated by tools/publishing/generate-node-readline.mjs; do not edit. Node ${NODE} internalBinding('icu').getStringWidth per code point.\nexport const CODE_POINT_WIDTH_RUNS = [${codePointWidthRuns().join(',')}];\n`,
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
  await emit(mode, out, files, 'node-readline', 'pnpm node-readline:generate');
  return { built, files };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const mode = cliMode(process.argv, 'generate-node-readline.mjs', ADR);
  const { built, files } = await generate(mode);
  console.log(
    `node-readline ${mode}: Node ${NODE}, ${built.modules.length} modules, ${Buffer.byteLength(files['node-readline.js'])} bytes, ${built.sha}`,
  );
}
