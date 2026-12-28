/**
 * The realm's one `util.inspect`/`format`: Node v24.16.0's own `lib/internal/util/inspect.js`
 * (`generated/`, `tools/publishing/generate-node-inspect.mjs`, ADR-0663) and what it reads outside
 * itself. `console.*`, `util.*`, the REPL, `node -p` and Node's error texts all print through it.
 */
import { isNodeBuiltinSpecifier, readBuiltinUncached } from '../builtin-registry.ts';
import { type Mod, fail, nodeInternals } from '../internals/bindings.ts';
import { primordials } from '../primordials/node-primordials.ts';
import { types as utilTypes } from '../util/util-types.ts';
import { engineDetails, followPromise, hexOf } from './engine-details.ts';
import createNodeInspect from './generated/node-inspect.js';
import { inspectTypes } from './slot-class.ts';
import { icuStringWidth } from './string-width.ts';

export { followPromise, notePromise } from './engine-details.ts';
export { noteBuiltInPrototype } from './slot-class.ts';

export type Stylize = (text: string, styleType: string) => string;

/** Node's `util.inspect` options; an unknown one reaches a custom inspect function as given. */
export interface InspectOptions {
  showHidden?: boolean;
  /** Nesting levels before `[Object]`/`[Array]`; `null`: no limit. */
  depth?: number | null;
  colors?: unknown;
  customInspect?: boolean;
  showProxy?: boolean;
  maxArrayLength?: number | null;
  maxStringLength?: number | null;
  breakLength?: number;
  compact?: boolean | number;
  sorted?: boolean | ((a: string, b: string) => number);
  getters?: boolean | 'get' | 'set';
  numericSeparator?: boolean;
  stylize?: Stylize;
  [option: string]: unknown;
}

export interface Inspect {
  (
    value: unknown,
    options?: InspectOptions | boolean,
    depth?: number | null,
    colors?: boolean,
  ): string;
  readonly custom: symbol;
  defaultOptions: InspectOptions;
  colors: Record<string, unknown>;
  styles: Record<string, unknown>;
}

interface NodeInspect {
  readonly inspect: Inspect;
  readonly format: (...args: unknown[]) => string;
  readonly formatWithOptions: (options: InspectOptions, ...args: unknown[]) => string;
  readonly getStringWidth: (text: string, removeControlChars?: boolean) => number;
  readonly stripVTControlCharacters: (text: string) => string;
}

const P = primordials as typeof primordials & {
  readonly StringPrototypeIndexOf: (self: string, search: string, from?: number) => number;
  readonly StringPrototypeReplace: (self: string, pattern: RegExp, to: string) => string;
  readonly SafeSet: new (values: readonly string[]) => object;
};

let fileHref = (path: string): string => `file://${path}`;
/**
 * Node's internal `pathToFileUrlHref`, installed by the realm before guest code: a guest's
 * replaced `url.pathToFileURL` export does not reach the stack-frame marks.
 */
export function setInspectFileHref(convert: (path: string) => string): void {
  fileHref = convert;
}

interface Context {
  readonly stylize: Stylize;
}
/** Node prints the entries V8 previews; JS reads an iterator's only by using them up. */
const unknownItems = (ctx: Context): string[] => [ctx.stylize('<items unknown>', 'special')];

/**
 * A namespace's export as V8's own property: a value, not rifty's accessor. An export in its dead
 * zone throws Node's `ReferenceError` (`<uninitialized>`); one of a builtin that is a gap stays an
 * accessor.
 */
function exportDescriptor(namespace: object, key: PropertyKey): PropertyDescriptor | undefined {
  const own = P.ObjectGetOwnPropertyDescriptor(namespace, key);
  if (own?.get === undefined) return own;
  try {
    return { value: P.ReflectGet(namespace, key), enumerable: own.enumerable === true };
  } catch (error) {
    if (utilTypes.isNativeError(error) && error.name === 'ReferenceError') throw error;
    return own;
  }
}

type ShownStack = (stack: string, error: object) => string;
let shownStack: ShownStack = (stack) => stack;

/** `print` with every error stack in it as `show` gives it: the fatal report's, without rifty's frames. */
export function inspectWithStacks(show: ShownStack, print: () => string): string {
  const outer = shownStack;
  shownStack = show;
  try {
    return print();
  } finally {
    shownStack = outer;
  }
}

/** What Node's file declares and rifty replaces (`OWN` of the generator). */
const replaced = () => ({
  /** `/^[A-Z][a-zA-Z0-9]+$/` of Node's `globalThis` when its inspect loads (live Node v24.16.0). */
  builtInObjects: new P.SafeSet([
    'Object',
    'Function',
    'Array',
    'Number',
    'Infinity',
    'NaN',
    'Boolean',
    'String',
    'Symbol',
    'Date',
    'Promise',
    'RegExp',
    'Error',
    'AggregateError',
    'EvalError',
    'RangeError',
    'ReferenceError',
    'SyntaxError',
    'TypeError',
    'URIError',
    'JSON',
    'Math',
    'Intl',
    'ArrayBuffer',
    'Atomics',
    'Uint8Array',
    'Int8Array',
    'Uint16Array',
    'Int16Array',
    'Uint32Array',
    'Int32Array',
    'BigUint64Array',
    'BigInt64Array',
    'Uint8ClampedArray',
    'Float32Array',
    'Float64Array',
    'DataView',
    'Map',
    'BigInt',
    'Set',
    'Iterator',
    'WeakMap',
    'WeakSet',
    'Proxy',
    'Reflect',
    'FinalizationRegistry',
    'WeakRef',
  ]),
  exportDescriptor,
  formatIterator: (_braces: unknown, ctx: Context) => unknownItems(ctx),
  formatWeakMap: unknownItems,
  formatWeakSet: unknownItems,
  markNodeModules,
  shownStack: (stack: string, error: object) => shownStack(stack, error),
});

/**
 * Node's, but a `node_modules/<file>` with no separator after it ends the marks: Node 24.16.0 loops
 * on it (`moduleEnd` -1 restarts the search) until it runs out of heap.
 */
function markNodeModules(ctx: Context, line: string): string {
  let marked = '';
  let lastPos = 0;
  let searchFrom = 0;
  for (;;) {
    const at = P.StringPrototypeIndexOf(line, 'node_modules', searchFrom);
    if (at === -1) break;
    const separator = line[at - 1] as string;
    const after = line[at + 12];
    if ((after !== '/' && after !== '\\') || (separator !== '/' && separator !== '\\')) {
      searchFrom = at + 1;
      continue;
    }
    const moduleStart = at + 13;
    let moduleEnd = P.StringPrototypeIndexOf(line, separator, moduleStart);
    if (moduleEnd !== -1 && line[moduleStart] === '@')
      moduleEnd = P.StringPrototypeIndexOf(line, separator, moduleEnd + 1);
    if (moduleEnd === -1) break;
    marked += P.StringPrototypeSlice(line, lastPos, moduleStart);
    marked += ctx.stylize(P.StringPrototypeSlice(line, moduleStart, moduleEnd), 'module');
    lastPos = moduleEnd;
    searchFrom = moduleEnd;
  }
  return lastPos === 0 ? line : marked + P.StringPrototypeSlice(line, lastPos);
}

/** All the formatter asks of `Buffer`: `(0, count)`. */
function hexSlice(this: Uint8Array, _start: number, count: number): string {
  return hexOf(this, count);
}

function create(): NodeInspect {
  const internalBindings: Mod = {
    icu: { getStringWidth: icuStringWidth },
    types: inspectTypes,
    util: engineDetails,
  };
  const bindings: Readonly<Record<string, () => unknown>> = {
    buffer: () => ({ Buffer: { prototype: { hexSlice } } }),
    'internal/assert': () => nodeInternals('internal/assert'),
    'internal/bootstrap/realm': () => ({
      BuiltinModule: {
        exists: (id: string) =>
          P.StringPrototypeStartsWith(id, 'internal/') || isNodeBuiltinSpecifier(id),
      },
    }),
    'internal/errors': () => nodeInternals('internal/errors'),
    'internal/url': () => ({
      pathToFileURL: (path: string) => ({ href: fileHref(path) }),
      get URL() {
        return globalThis.URL;
      },
    }),
    'internal/util/types': () => inspectTypes,
    'internal/validators': () => nodeInternals('internal/validators'),
    'rifty/inspect': replaced,
  };
  const load = createNodeInspect(
    primordials,
    (id) => internalBindings[id] ?? fail(`node-inspect: no internalBinding ${id}`),
    (id) => (bindings[id] ?? fail(`node-inspect: no binding ${id}`))(),
    // Node's `safeGetCWD`: the active process's live `cwd()`; none throws, and no frame is marked.
    { cwd: () => (readBuiltinUncached('process') as { cwd(): string }).cwd() },
  );
  return load('internal/util/inspect') as unknown as NodeInspect;
}

// `@__PURE__`: a bundle that prints nothing keeps none (trap io-treeshake-side-effect).
const node = /* @__PURE__ */ create();
export const inspect = /* @__PURE__ */ (() => node.inspect)();
export const format = /* @__PURE__ */ (() => node.format)();
export const formatWithOptions = /* @__PURE__ */ (() => node.formatWithOptions)();
export const getStringWidth = /* @__PURE__ */ (() => node.getStringWidth)();
export const stripVTControlCharacters = /* @__PURE__ */ (() => node.stripVTControlCharacters)();

const resolved = Promise.resolve();

/** The user's frame and the loader's below it, as `inspect` prints them. */
const EVAL_FRAMES = /(\n +)at (?:eval \()?(\[(?:eval|stdin)\]:\d+:\d+)\)?(?:\n.*? at .*)*/u;

/**
 * Node CLI `-p`'s line for a promise, or a Proxy of one, `options` the console's for stdout: Node's
 * `log` reads its state at once, rifty in a snapshot turn. Any other value goes to the console's `log` itself.
 */
export async function formatNodeEvalPrintValue(
  value: unknown,
  options: InspectOptions,
): Promise<string> {
  followPromise(value);
  await resolved;
  const text = inspect(value, options);
  return P.StringPrototypeIndexOf(text, '<rejected>') === -1
    ? text
    : P.StringPrototypeReplace(text, EVAL_FRAMES, '$1at $2');
}
