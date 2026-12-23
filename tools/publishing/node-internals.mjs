// Node's internals that the generated sets loaded with the runtime read, one copy per realm
// (`generate-node-internals.mjs` → io `internals/generated/`): the names and codes taken
// (`internal/assert` and `internal/util/inspect` are carried whole).
// `checkInternals` refuses a set that carries one of these modules itself or reads what is not here.
import { readFile } from 'node:fs/promises';

export const INTERNALS = {
  'internal/assert': ['fail'],
  'internal/errors': [
    'AbortError',
    'ErrnoException',
    'UVException',
    'aggregateTwoErrors',
    'codes',
    'genericNodeError',
    'hideStackFrames',
    'isErrorStackTraceLimitWritable',
    'isStackOverflowError',
    'kEnhanceStackBeforeInspector',
    'overrideStackTrace',
    'uvErrmapGet',
  ],
  'internal/util': [
    'SideEffectFreeRegExpPrototypeSymbolReplace',
    'assignFunctionName',
    'customInspectSymbol',
    'deprecate',
    'deprecateInstantiation',
    'isError',
    'isWindows',
    'join',
    'kEmptyObject',
    'kEnumerableProperty',
    'lazyDOMException',
    'normalizeEncoding',
    'once',
    'promisify',
    'removeColors',
    'setOwnProperty',
    'spliceOne',
  ],
  'internal/util/inspect': [
    'format',
    'formatWithOptions',
    'getStringWidth',
    'identicalSequenceRange',
    'inspect',
    'inspectWithStacks',
    'stripVTControlCharacters',
  ],
  'internal/validators': [
    'checkRangesOrGetDefault',
    'kValidateObjectAllowArray',
    'kValidateObjectAllowObjects',
    'kValidateObjectAllowObjectsAndNull',
    'validateAbortSignal',
    'validateArray',
    'validateBoolean',
    'validateBooleanArray',
    'validateBuffer',
    'validateFiniteNumber',
    'validateFunction',
    'validateInt32',
    'validateInteger',
    'validateNumber',
    'validateObject',
    'validateOneOf',
    'validateString',
    'validateStringArray',
    'validateThisInternalField',
    'validateUint32',
    'validateUnion',
  ],
};
/** `internal/errors` codes thrown. */
export const CODES = [
  'ERR_ARG_NOT_ITERABLE',
  'ERR_ASYNC_CALLBACK',
  'ERR_ASYNC_TYPE',
  'ERR_BROTLI_INVALID_PARAM',
  'ERR_BUFFER_TOO_LARGE',
  'ERR_FS_EISDIR',
  'ERR_ILLEGAL_CONSTRUCTOR',
  'ERR_INCOMPATIBLE_OPTION_PAIR',
  'ERR_INTERNAL_ASSERTION',
  'ERR_INVALID_ARG_TYPE',
  'ERR_INVALID_ARG_VALUE',
  'ERR_INVALID_ASYNC_ID',
  'ERR_INVALID_CURSOR_POS',
  'ERR_INVALID_RETURN_VALUE',
  'ERR_INVALID_STATE',
  'ERR_INVALID_THIS',
  'ERR_METHOD_NOT_IMPLEMENTED',
  'ERR_MISSING_ARGS',
  'ERR_MISSING_OPTION',
  'ERR_MULTIPLE_CALLBACK',
  'ERR_NO_CRYPTO',
  'ERR_NO_TYPESCRIPT',
  'ERR_OUT_OF_RANGE',
  'ERR_PARSE_ARGS_INVALID_OPTION_VALUE',
  'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL',
  'ERR_PARSE_ARGS_UNKNOWN_OPTION',
  'ERR_PERFORMANCE_INVALID_TIMESTAMP',
  'ERR_PERFORMANCE_MEASURE_INVALID_OPTIONS',
  'ERR_SOCKET_BAD_PORT',
  'ERR_STREAM_ALREADY_FINISHED',
  'ERR_STREAM_CANNOT_PIPE',
  'ERR_STREAM_DESTROYED',
  'ERR_STREAM_NULL_VALUES',
  'ERR_STREAM_PREMATURE_CLOSE',
  'ERR_STREAM_PUSH_AFTER_EOF',
  'ERR_STREAM_UNABLE_TO_PIPE',
  'ERR_STREAM_UNSHIFT_AFTER_END_EVENT',
  'ERR_STREAM_WRITE_AFTER_END',
  'ERR_SYSTEM_ERROR',
  'ERR_TRAILING_JUNK_AFTER_STREAM_END',
  'ERR_UNHANDLED_ERROR',
  'ERR_UNKNOWN_ENCODING',
  'ERR_UNKNOWN_SIGNAL',
  'ERR_USE_AFTER_CLOSE',
  'ERR_WEBASSEMBLY_NOT_SUPPORTED',
  'ERR_ZSTD_INVALID_PARAM',
];

const errors = await readFile(
  new URL('./node-events/vendor/lib/internal/errors.js', import.meta.url),
  'utf8',
);
/**
 * Of a set's module ids, its bound ids → members read, and the `ERR_*` names of its text: throws where
 * it would run a second copy of {@link INTERNALS} (`own` excepted), or read what the one copy lacks.
 */
export function checkInternals(label, { ids, bindings, codes, own: allowed = [] }) {
  const own = ids.filter((id) => id in INTERNALS && !allowed.includes(id));
  if (own.length)
    throw new Error(
      `${label}: carries its own ${own.join(', ')}; bind them to io's nodeInternals (tools/publishing/node-internals.mjs)`,
    );
  const missing = Object.entries(INTERNALS).flatMap(([id, names]) =>
    (bindings[id] ?? []).filter((name) => !names.includes(name)).map((name) => `${id} ${name}`),
  );
  for (const code of codes)
    if (!CODES.includes(code) && errors.includes(`E('${code}'`)) missing.push(code);
  if (missing.length)
    throw new Error(
      `${label}: not in tools/publishing/node-internals.mjs: ${missing.sort().join(', ')}; add and run pnpm node-internals:generate`,
    );
}
