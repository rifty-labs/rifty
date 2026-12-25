// Node's per-process JS timeline. Native observer counters and bootstrap clocks
// aren't available. The host EventTarget needs construction with its own brand.
// `util.parseArgs`'s two files ride along (`builtins/perf/parse-args.ts`).
import { fileURLToPath } from 'node:url';
import { PINS, VENDOR } from './generate-node-events.mjs';
import { buildModuleSet, printNamedLoader } from './node-module-set.mjs';
import { NODE, cliMode, emit, nodeLicensePart, vendorReader } from './node-sources.mjs';

const mode = cliMode(process.argv, 'generate-node-perf.mjs', 'node-perf');
const out = fileURLToPath(
  new URL('../../packages/runtime-js/src/builtins/perf/generated/', import.meta.url),
);
const common = vendorReader(VENDOR, PINS, 'node-events');
const perf = vendorReader(
  fileURLToPath(new URL('./node-perf/vendor/', import.meta.url)),
  {
    'lib/internal/perf/performance.js':
      'fea8e9fafd2f580d9b6553487484e5b7c0070a86f6b62f0a1df429d5803f48e2',
    'lib/internal/perf/performance_entry.js':
      '8f13ef192d56d23ab344f3ccf760cf3cbfc625277378006bdfc0415d4b7791ee',
    'lib/internal/perf/resource_timing.js':
      'ad7ffef84d082bf0bd97f5e85bc99548a80a5205dc5a245573debde84a7601f4',
    'lib/internal/perf/usertiming.js':
      '51f709377b76dd94dc50ed3fee62037b5629ef3337155588b51860bdf83f04b3',
    'lib/internal/perf/observe.js':
      '4317a10d8d147dd1a2bf27a83bb84c80c36d131c91895fa314130f4808de283a',
    'lib/internal/perf/event_loop_delay.js':
      'e6b8f9a013f501332e17951abed6717f0c4b85fd3e3b3da02ad7a952cea3449e',
    'lib/internal/histogram.js': 'f58d668e628819bbf078690ac3c14a4c7250c530df6c1b6a41d1df97b1d2ce8d',
    'lib/internal/util/parse_args/parse_args.js':
      '9effe6eb9db8d953a6b4433c334a169c07a21d2b3ae25ad97fcb1369db9a767c',
    'lib/internal/util/parse_args/utils.js':
      '98d6355bd61ad6bbf6087b9bb7a16fa4f5dc7fdd7f0280e82fd86a88dae99a2f',
  },
  'node-perf',
);

const isOwn = (id) => /^internal\/(?:perf\/|histogram$|util\/parse_args\/)/u.test(id);
async function read(id) {
  const path = `lib/${id}.js`;
  if (!isOwn(id)) return common.vendored(path);
  const source = await perf.vendored(path);
  if (id === 'internal/perf/observe')
    return (
      source
        .replaceAll('maybeDecrementObserverCounts(this.#entryTypes);', '')
        .replace('  deprecate,', '')
        // Only rifty's native-type refusal rolls back. Node keeps the mode on invalid input.
        .replace(
          'switch (this.#type)',
          `
        const previousMode = this.#type;
        const previousTypes = this.#entryTypes;
        const admit = (type) => {
          if (type === 'resource' || type === 'mark' || type === 'measure') return;
          this.#type = previousMode;
          this.#entryTypes = previousTypes;
          unsupportedObservation();
        };
        switch (this.#type)`,
        )
        .replace('this.#entryTypes.clear();', 'this.#entryTypes = new SafeSet();')
        .replace('this.#entryTypes.add(entryTypes[n]);', 'admit(entryTypes[n]);')
        .replace(
          'maybeIncrementObserverCount(entryTypes[n]);',
          'this.#entryTypes.add(entryTypes[n]);',
        )
        .replace('this.#entryTypes.add(type);', 'admit(type);')
        .replace('maybeIncrementObserverCount(type);', 'this.#entryTypes.add(type);')
    );
  if (id === 'internal/perf/performance')
    return (
      source
        .replace(
          /return ReflectConstruct\(function Performance\(\) \{[\s\S]*?\}, \[\], Performance\);/u,
          'const target = ReflectConstruct(EventTarget, [], Performance); target[kPerformanceBrand] = true; return target;',
        )
        .replace('  ObjectDefineProperties,', '  ObjectDefineProperties, ObjectHasOwn,')
        .replace('  initEventTarget,', '')
        .replace('  ERR_ILLEGAL_CONSTRUCTOR,', '  ERR_ILLEGAL_CONSTRUCTOR, ERR_INVALID_THIS,')
        .replace(
          "defineEventHandler(Performance.prototype, 'resourcetimingbufferfull');",
          "defineEventHandler(Performance.prototype, 'resourcetimingbufferfull', 'resourcetimingbufferfull', ERR_INVALID_THIS);",
        )
        .replace(
          /writable: true,\s+value: nodeTiming,/u,
          'get() { return nodeTiming.nodeTiming; },',
        )
        // Printing reads no missing reading: the member shows as the accessor it is, a program's own as Node's.
        .replace(
          /(inspect\(\{\s+)nodeTiming: this.nodeTiming,/u,
          '$1get nodeTiming() { return nodeTiming.nodeTiming; }, ...(ObjectHasOwn(this, "nodeTiming") && { nodeTiming: this.nodeTiming }),',
        )
        .replace(
          /return \{\s+nodeTiming: this.nodeTiming,[\s\S]*?\};/u,
          'return { timeOrigin: this.timeOrigin };',
        )
    );
  return source;
}
const set = await buildModuleSet({
  label: 'node-perf',
  roots: [
    'internal/perf/performance',
    'internal/perf/event_loop_delay',
    'internal/util/parse_args/parse_args',
  ],
  read,
  isWhole: (id) =>
    [
      'internal/histogram',
      'internal/perf/performance_entry',
      'internal/perf/resource_timing',
      'internal/perf/usertiming',
      'internal/util/parse_args/utils',
    ].includes(id),
  prelude: {
    'internal/util': `const {customInspectSymbol, kEmptyObject, kEnumerableProperty, lazyDOMException} = require('perf/util');\n`,
    'internal/perf/observe': "const {unsupportedObservation} = require('perf/util');\n",
  },
  wants: {
    'internal/perf/observe': ['PerformanceObserver', 'PerformanceObserverEntryList'],
  },
  expected: {
    bindings: {
      'internal/assert': [],
      'internal/errors': ['codes'],
      'internal/event_target': ['Event', 'EventTarget', 'defineEventHandler', 'kTrustEvent'],
      'internal/options': ['getOptionValue'],
      'internal/perf/event_loop_utilization': ['eventLoopUtilization'],
      'internal/perf/nodetiming': ['[computed]', 'nodeTiming'],
      'internal/perf/timerify': [],
      'internal/perf/utils': ['getTimeOriginTimestamp', 'now'],
      'internal/validators': [
        'validateArray',
        'validateBoolean',
        'validateBooleanArray',
        'validateFunction',
        'validateInteger',
        'validateNumber',
        'validateObject',
        'validateString',
        'validateStringArray',
        'validateThisInternalField',
        'validateUnion',
      ],
      'internal/webidl': ['convertToInt'],
      'internal/worker/js_transferable': [
        'kClone',
        'kDeserialize',
        'markTransferMode',
        'structuredClone',
      ],
      'perf/util': [
        'customInspectSymbol',
        'kEmptyObject',
        'kEnumerableProperty',
        'lazyDOMException',
        'unsupportedObservation',
      ],
      timers: ['setImmediate'],
      util: ['inspect'],
    },
    internalBindings: ['performance'],
    hostGlobals: ['arguments', 'undefined'],
  },
});

const code = await printNamedLoader('node-perf', 'createNodePerf', set);
await emit(
  mode,
  out,
  {
    'node-perf.js': `// Generated by tools/publishing/generate-node-perf.mjs. Node ${NODE}, MIT, node.LICENSE.\n${code}`,
    'node.LICENSE': `${nodeLicensePart(await common.vendored('LICENSE')).trimEnd()}\n`,
    'sources.json': `${JSON.stringify({ node: NODE, sources: { ...perf.sources, ...common.sources } }, null, 2)}\n`,
  },
  'node-perf',
  'pnpm node-perf:generate',
);
