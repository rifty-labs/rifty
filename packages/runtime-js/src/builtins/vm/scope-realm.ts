/**
 * The built-ins of a scope-engine context. `eval`, the `Function` kinds, `Date`, `console` and the
 * namespace objects are its own; every other one is the realm's, shared by all contexts, because
 * the engine makes its instances (`[]`, errors, promises, `Map.groupBy`) for the realm alone.
 */

import { noteBuiltInPrototype } from '@riftydev/io/internal';
import { installedProxyIdentity } from '../../internal/proxy-identity.ts';
import { defineGc } from '../../internal/v8-flags.ts';
import { maskSource, unmaskSource, wrapFunction } from '../host-async-hold.ts';
import { realmGlobals, realmMembers } from './realm-snapshot.ts';
import type { ContextCodeGeneration } from './types.ts';

const {
  defineProperties,
  defineProperty,
  getOwnPropertyDescriptor,
  getOwnPropertyDescriptors,
  getPrototypeOf,
  setPrototypeOf,
} = Object;
const { construct } = Reflect;

/** A `vm` context's global names in Node's order. */
const NAMES =
  'Object Function Array Number parseFloat parseInt Infinity NaN undefined Boolean String Symbol Date Promise RegExp Error AggregateError EvalError RangeError ReferenceError SyntaxError TypeError URIError globalThis JSON Math Intl ArrayBuffer Atomics Uint8Array Int8Array Uint16Array Int16Array Uint32Array Int32Array BigUint64Array BigInt64Array Uint8ClampedArray Float32Array Float64Array DataView Map BigInt Set Iterator WeakMap WeakSet Proxy Reflect FinalizationRegistry WeakRef decodeURI decodeURIComponent encodeURI encodeURIComponent escape unescape eval isFinite isNaN console SuppressedError DisposableStack AsyncDisposableStack Float16Array SharedArrayBuffer WebAssembly'.split(
    ' ',
  );
const CONSOLE =
  'debug error info log warn dir dirxml table trace group groupCollapsed groupEnd clear count countReset assert profile profileEnd time timeLog timeEnd timeStamp context createTask'.split(
    ' ',
  );

export const hostEval = realmGlobals.eval?.value as (code: string) => unknown;
const HostDate = realmGlobals.Date?.value as DateConstructor;
const { Date: dateStatics = {}, datePrototype = {}, ...namespaces } = realmMembers;

type Constructor = new (...args: unknown[]) => object;

const FUNCTION_KINDS = [
  ['function', () => {}],
  ['async function', async () => {}],
  ['function*', function* () {}],
  ['async function*', async function* () {}],
].map(([keyword, sample]) => ({
  keyword: keyword as string,
  prototype: getPrototypeOf(sample) as { constructor: Constructor },
}));

/** Whose `constructor` is one of the realm's `Function` kinds: a function, or the kind's prototype. */
export function functionKind(object: unknown): number {
  const made = typeof object === 'function' ? object.constructor : undefined;
  return FUNCTION_KINDS.findIndex(
    ({ prototype }) => prototype === object || prototype.constructor === made,
  );
}

export interface ContextBuiltins {
  readonly eval: (code: unknown) => unknown;
  /** The context's constructors by {@link functionKind}. */
  readonly functions: readonly object[];
}

export function refuseStrings(codeGeneration: ContextCodeGeneration | undefined): void {
  if (codeGeneration?.strings === false)
    throw new EvalError('Code generation from strings disallowed for this context');
}

/** Defines the built-ins on `inner`; `evaluate` runs the source of an indirect `eval`. */
export function defineBuiltins(
  inner: object,
  global: object,
  codeGeneration: ContextCodeGeneration | undefined,
  evaluate: (source: string) => unknown,
): ContextBuiltins {
  const contextEval = {
    eval(code: unknown): unknown {
      refuseStrings(codeGeneration);
      return typeof code === 'string' ? evaluate(code) : code;
    },
  }.eval;
  maskSource(contextEval, hostEval);
  const functions: object[] = [];
  for (const { keyword, prototype } of FUNCTION_KINDS) {
    const host = unmaskSource(prototype.constructor) as Constructor;
    const make = (args: unknown[], target?: object): object => {
      refuseStrings(codeGeneration);
      const texts = args.map((value) => `${value}`);
      construct(host, texts); // the engine's own SyntaxError
      const body = texts.pop() ?? '';
      const made = evaluate(`(${keyword} anonymous(${texts.join(',')}\n) {\n${body}\n})`) as object;
      if (target && target !== contextFunction)
        setPrototypeOf(made, (target as { prototype: object }).prototype);
      return made;
    };
    const contextFunction: object = wrapFunction(host, {
      apply: (_target, _self, args) => make(args),
      construct: (_target, args, target) => make(args, target),
      // The other kinds extend `Function`.
      getPrototypeOf: (target) =>
        functions[0] === contextFunction ? getPrototypeOf(target) : (functions[0] ?? null),
    });
    functions.push(contextFunction);
  }

  const own = new Map<string, unknown>([
    ['eval', contextEval],
    ['Function', functions[0]],
    ['globalThis', global],
    ['Date', contextDate()],
    ['console', contextConsole()],
    // Installed after the snapshot; `util.types.isProxy` knows the Proxies it makes.
    ['Proxy', installedProxyIdentity()?.Proxy ?? realmGlobals.Proxy?.value],
    ['WebAssembly', contextWebAssembly(codeGeneration)],
  ]);
  for (const name in namespaces)
    own.set(name, Object.create(Object.prototype, namespaces[name] ?? {}));
  for (const name of NAMES) {
    const descriptor = realmGlobals[name];
    if (!descriptor) continue;
    defineProperty(
      inner,
      name,
      own.has(name)
        ? { value: own.get(name), writable: true, enumerable: false, configurable: true }
        : { ...descriptor, enumerable: false },
    );
  }
  defineGc(inner);
  return { eval: contextEval, functions };
}

/** Fake timers and `Date.now = …` in one context stay there. */
function contextDate(): object {
  const own = function Date(...args: unknown[]): unknown {
    return new.target ? construct(HostDate, args, new.target) : HostDate();
  };
  const prototype = Object.create(Object.prototype, {
    ...datePrototype,
    constructor: { ...datePrototype.constructor, value: own },
  }) as object;
  defineProperties(own, {
    ...dateStatics,
    prototype: { ...dateStatics.prototype, value: prototype },
  });
  noteBuiltInPrototype(prototype, 'Date');
  maskSource(own, HostDate);
  return own;
}

/** The inspector's console, as in Node: it prints nothing. */
function contextConsole(): object {
  const own: object = {};
  for (const name of CONSOLE) defineProperty(own, name, enumerable({ [name]() {} }[name]));
  return defineProperty(own, Symbol.toStringTag, { value: 'console', configurable: true });
}

const enumerable = (value: unknown): PropertyDescriptor => ({
  value,
  writable: true,
  enumerable: true,
  configurable: true,
});

const isBuffer = (value: unknown): boolean =>
  ArrayBuffer.isView(value) ||
  value instanceof ArrayBuffer ||
  (typeof SharedArrayBuffer === 'function' && value instanceof SharedArrayBuffer);

function contextWebAssembly(codeGeneration: ContextCodeGeneration | undefined): object | undefined {
  const host = realmGlobals.WebAssembly?.value as typeof WebAssembly | undefined;
  if (!host) return undefined;
  const own = Object.create(getPrototypeOf(host), getOwnPropertyDescriptors(host)) as object;
  if (codeGeneration?.wasm !== false) return own;
  const refused = (api: string) =>
    new host.CompileError(`WebAssembly.${api}(): Wasm code generation disallowed by embedder`);
  const guard = (api: string, refuses: ProxyHandler<object>): void => {
    const original = getOwnPropertyDescriptor(host, api);
    if (original?.value)
      defineProperty(own, api, { ...original, value: wrapFunction(original.value, refuses) });
  };
  guard('Module', {
    construct() {
      throw refused('Module');
    },
  });
  for (const api of ['compile', 'compileStreaming', 'instantiateStreaming'])
    guard(api, { apply: () => Promise.reject(refused(api)) });
  guard('instantiate', {
    apply: (original, self, args) =>
      isBuffer(args[0])
        ? Promise.reject(refused('instantiate'))
        : Reflect.apply(original as (...rest: unknown[]) => unknown, self, args),
  });
  return own;
}
