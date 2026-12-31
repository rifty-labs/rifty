/**
 * A context of the scope engine: the sandbox object seen as a global object, the top-level `let`,
 * `const` and classes of its scripts, and what the rewritten code (`context-source.ts`) calls.
 *
 * As in Node, the sandbox comes first and takes every write; what it lacks is on `inner`: the
 * built-ins, and a declared `var` until it gets a value.
 */

import { asyncContext } from '@riftydev/io/internal';
import { restoreMessage } from '../../internal/error-stack-hook.ts';
import { installedProxyIdentity, runtimeProxy } from '../../internal/proxy-identity.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { type ContextSource, type HelperKind, rewriteDirectEval } from './context-source.ts';
import { unknownSyntax } from './context-syntax.ts';
import { PREFIX } from './context-text.ts';
import {
  type ContextBuiltins,
  defineBuiltins,
  functionKind,
  hostEval,
  refuseStrings,
} from './scope-realm.ts';
import type { ContextCodeGeneration } from './types.ts';

const { defineProperty, getOwnPropertyDescriptor, isExtensible } = Object;
const { deleteProperty, ownKeys, set } = Reflect;
const define = Reflect.defineProperty;

/** A `let`, `const` or class not initialised yet. */
export const UNINITIALISED = Symbol('uninitialised');
const MISSING = Symbol('missing');

type Names = Record<PropertyKey, unknown>;
type AnyFunction = (...args: never[]) => unknown;

/** `error` without the frames of `helper` and what it called. */
function thrownBy(error: Error, helper: AnyFunction | undefined): Error {
  if (helper) Error.captureStackTrace(error, helper);
  return error;
}

const enumerable = (value: unknown): PropertyDescriptor => ({
  value,
  writable: true,
  enumerable: true,
  configurable: true,
});

export class ScopeContext {
  readonly inner = Object.create(Object.create(Object.prototype)) as Names;
  /** `inner` itself where the context is no given object (`DONT_CONTEXTIFY`): then it is the global object too. */
  readonly sandbox: Names;
  readonly lexicals = Object.create(null) as Names;
  readonly global: Names;
  /** The object of the `with` around every script: names no helper stands for. */
  readonly scope: object;
  readonly record: object;
  readonly #constants = new Set<string>();
  /** Declared by a script: `delete` refuses them. */
  readonly #declared = new Set<PropertyKey>();
  readonly #builtins: ContextBuiltins;
  readonly #codeGeneration: ContextCodeGeneration | undefined;
  /** The names a destructuring declaration is about to initialise. */
  #initialising: readonly string[] = [];
  /** The next missing name is the operand of a `typeof`. */
  #typeof = false;
  /**
   * What the next read of `eval` is: the engine's own, to start a script, or the callee of a direct
   * call (`given`: it got the realm's). Every other read gets the context's.
   */
  #eval: 'start' | 'callee' | 'given' | undefined;

  constructor(
    sandbox: object | undefined,
    codeGeneration: ContextCodeGeneration | undefined,
    evaluate: (source: string) => unknown,
  ) {
    this.sandbox = (sandbox ?? this.inner) as Names;
    this.#codeGeneration = codeGeneration;
    this.global = sandbox ? this.#makeGlobal() : this.inner;
    this.#builtins = defineBuiltins(this.inner, this.global, codeGeneration, evaluate);
    this.scope = this.#makeScope();
    this.record = this.#makeRecord();
  }

  /** The declarations of a script or a global `eval`, before its first statement. */
  declare(
    { vars, functions, lexicals }: ContextSource,
    deletable: boolean,
    around: readonly string[] = [],
  ): void {
    for (const name of [...vars, ...lexicals.map((lexical) => lexical.name)])
      if (name in this.lexicals || around.includes(name)) throw redeclared(name);
    for (const { name } of lexicals)
      if (
        this.#declared.has(name) ||
        getOwnPropertyDescriptor(this.inner, name)?.configurable === false
      )
        throw redeclared(name);
    for (const { name, constant } of lexicals) {
      this.lexicals[name] = UNINITIALISED;
      if (constant) this.#constants.add(name);
    }
    const plain = this.inner === this.sandbox;
    const declared = new Set(functions);
    for (const name of vars) {
      if (declared.has(name) && this.#refusesFunction(name, plain))
        throw deletable ? new TypeError(redeclared(name).message) : redeclared(name);
      if (deletable && !plain ? name in this.global : Object.hasOwn(this.inner, name)) continue;
      if (!isExtensible(this.inner))
        throw new TypeError(`Cannot add property ${name}, object is not extensible`);
      const configurable = deletable || !plain;
      defineProperty(this.inner, name, { ...enumerable(undefined), configurable });
      if (!deletable) this.#declared.add(name);
    }
  }

  /**
   * A function may not take `name`. Its own global: the spec's rule. A given object, as V8 sees it
   * through Node's interceptor: a fixed property read-only or not enumerable (an accessor is never
   * read-only), the object's or else the context's own. V8 does not see a Proxy's: the trap is
   * asked, its answer and its throw dropped here.
   */
  #refusesFunction(name: string, plain: boolean): boolean {
    const proxy = !plain && installedProxyIdentity()?.isProxy(this.sandbox) === true;
    let own: PropertyDescriptor | undefined;
    try {
      own = getOwnPropertyDescriptor(this.sandbox, name);
    } catch (error) {
      if (!proxy) throw error;
    }
    if (proxy || !own) own = getOwnPropertyDescriptor(this.inner, name);
    if (!own || own.configurable) return false;
    return plain ? !(own.writable && own.enumerable) : !own.enumerable || own.writable === false;
  }

  start<T>(run: () => T): T {
    const initialising = this.#initialising;
    this.#initialising = [];
    this.#eval = 'start';
    try {
      return run();
    } finally {
      this.#initialising = initialising;
      // Not read when the stack ended before it.
      this.#eval = undefined;
    }
  }

  #lookup(name: string): unknown {
    if (name in this.lexicals) {
      const value = this.lexicals[name];
      if (value === UNINITIALISED) throw uninitialised(name);
      return value;
    }
    return name in this.sandbox || name in this.inner ? this.#get(name) : MISSING;
  }

  #get(name: PropertyKey): unknown {
    if (!(name in this.sandbox)) return this.inner[name];
    const value = this.sandbox[name];
    return value === this.sandbox ? this.global : value;
  }

  /** `false`: the property is read-only. */
  #set(name: PropertyKey, value: unknown): boolean {
    const { inner, sandbox } = this;
    if (inner === sandbox) return set(inner, name, value);
    if (name in sandbox)
      return (
        set(sandbox, name, value) || getOwnPropertyDescriptor(sandbox, name)?.writable !== false
      );
    if (getOwnPropertyDescriptor(inner, name)?.writable === false) return false;
    // An object that takes no more: the context keeps the name.
    return (typeof name !== 'symbol' && set(sandbox, name, value)) || set(inner, name, value);
  }

  #delete(name: PropertyKey): boolean {
    const { inner, sandbox } = this;
    if (this.#declared.has(name)) {
      // The context keeps the variable, the sandbox does not.
      const own = getOwnPropertyDescriptor(sandbox, name);
      if (own?.configurable && 'value' in own) inner[name] = own.value;
      deleteProperty(sandbox, name);
      return false;
    }
    return deleteProperty(sandbox, name) && deleteProperty(inner, name);
  }

  #makeGlobal(): Names {
    const { inner, sandbox } = this;
    /** A non-configurable property the proxy reports must be on its target too. */
    const mirrored = (name: PropertyKey): PropertyDescriptor | undefined => {
      const own = getOwnPropertyDescriptor(sandbox, name);
      if (!own) return getOwnPropertyDescriptor(inner, name);
      if (own.value === sandbox) own.value = this.global;
      if (!own.configurable) defineProperty(inner, name, own);
      return own;
    };
    return runtimeProxy(inner, {
      has: (_target, name) => name in sandbox || name in inner,
      get: (_target, name) => (name === 'eval' ? this.#readEval() : this.#get(name)),
      set: (_target, name, value, receiver) =>
        receiver === this.global
          ? this.#set(name, value)
          : set(name in sandbox ? sandbox : inner, name, value, receiver),
      deleteProperty: (_target, name) => this.#delete(name),
      getOwnPropertyDescriptor: (_target, name) => mirrored(name),
      defineProperty(_target, name, descriptor) {
        const defined = Reflect.defineProperty(sandbox, name, descriptor);
        if (defined) mirrored(name);
        return defined;
      },
      ownKeys: () => [...new Set([...ownKeys(inner), ...ownKeys(sandbox)])],
      preventExtensions() {
        throw new TypeError('Cannot prevent extensions');
      },
    });
  }

  #assign(name: string, value: unknown, helper?: AnyFunction): boolean {
    if (!(name in this.lexicals)) return this.#set(name, value);
    if (this.lexicals[name] === UNINITIALISED) {
      if (!this.#initialising.includes(name)) throw thrownBy(uninitialised(name), helper);
    } else if (this.#constants.has(name))
      throw thrownBy(new TypeError('Assignment to constant variable.'), helper);
    this.lexicals[name] = value;
    return true;
  }

  #makeScope(): object {
    const handler: ProxyHandler<object> = {
      has: (_target, name) => typeof name === 'string' && !name.startsWith(PREFIX),
      get: (_target, name) => {
        if (typeof name === 'symbol') return undefined;
        const operand = this.#typeof;
        this.#typeof = false;
        const value = name === 'eval' ? this.#readEval(true) : this.#lookup(name);
        if (value !== MISSING) return value;
        if (operand) return undefined;
        throw thrownBy(notDefined(name), handler.get as AnyFunction);
      },
      set: (_target, name, value) => this.#assign(name as string, value),
      deleteProperty: (_target, name) => !(name in this.lexicals) && this.#delete(name),
    };
    return new Proxy(Object.create(null) as object, handler);
  }

  /** `eval` for a name (`scoped`) or a property of the global object, which a `with` may read. */
  #readEval(scoped = false): unknown {
    const use = this.#eval;
    this.#eval = undefined;
    if (use === 'start') return hostEval;
    const value = scoped ? this.#lookup('eval') : this.#get('eval');
    if (use !== 'callee' || value !== this.#builtins.eval) return value;
    // The realm's `eval` itself makes a direct one; its argument was rewritten.
    this.#eval = 'given';
    return hostEval;
  }

  /** `$rvm`: the engine's side of the rewritten code. */
  #makeRecord(): object {
    const context = this;
    const { global, inner, lexicals, sandbox, scope } = this;
    /** The callee when `name` is not a function: the call throws, after its arguments. */
    const notCallable = (name: string): AnyFunction =>
      function call(): never {
        throw thrownBy(new TypeError(`${name} is not a function`), call);
      };
    return {
      __proto__: null,
      G: global,
      /** The cell the async context rewrite reads. */
      a: asyncContext,
      /** A name a helper did not find, or found uninitialised. */
      r(name: string, helper: AnyFunction): never {
        throw thrownBy(name in lexicals ? uninitialised(name) : notDefined(name), helper);
      },
      z: notCallable,
      S(name: string, value: unknown, helper?: AnyFunction): unknown {
        context.#assign(name, value, helper);
        return value;
      },
      /** An assignment in strict code. */
      A(name: string, value: unknown, helper: AnyFunction): unknown {
        // Node's interceptor lets a function through.
        if (
          (inner === sandbox || typeof value !== 'function') &&
          !(name in lexicals) &&
          !(name in global)
        )
          throw thrownBy(notDefined(name), helper);
        if (!context.#assign(name, value, helper)) {
          if (inner === sandbox) throw thrownBy(refusedWrite(inner, name), helper);
          throw thrownBy(
            new TypeError(
              getOwnPropertyDescriptor(context.inner, name)?.writable !== false
                ? `Cannot redefine property: ${name}`
                : `Cannot assign to read only property '${name}' of object '[object Object]'`,
            ),
            helper,
          );
        }
        return value;
      },
      /** `this` of a sloppy function. */
      T: (self: unknown) => (self === globalThis || self === scope ? global : self),
      /** Puts a declared function on the sandbox, or what a block has assigned to its name since. */
      d(name: string, declared: unknown, configurable?: true): unknown {
        if (typeof declared === 'function' && declared.name.startsWith(PREFIX))
          defineProperty(declared, 'name', { value: name, configurable: true });
        // On a given object it is an assignment, on a global of its own a definition.
        const given = inner !== sandbox;
        const assigned =
          given || getOwnPropertyDescriptor(inner, name)?.configurable === false
            ? set(sandbox, name, declared) || name in sandbox
            : false;
        if (!assigned)
          define(inner, name, { ...enumerable(declared), configurable: given || !!configurable });
        return declared;
      },
      l(name: string, value: unknown): void {
        lexicals[name] = value;
      },
      L(names: readonly string[]): void {
        context.#initialising = names;
      },
      /** Before `eval(`, with what `eval` is there: its next read is the callee. */
      D(value: unknown): true {
        context.#eval = value === context.#builtins.eval ? 'callee' : undefined;
        return true;
      },
      /** Right after the callee of `eval(` was read: what to do with its argument. */
      e(site: number, around: readonly string[] = []): (code: unknown) => unknown {
        const direct = context.#eval === 'given';
        context.#eval = undefined;
        return (code) => {
          if (!direct) return code;
          refuseStrings(context.#codeGeneration);
          if (typeof code !== 'string') return code;
          let source: ContextSource;
          try {
            const { source: text, mark } = rewriteScript(code, true);
            source = rewriteDirectEval(text, site, [...around, ...Object.keys(lexicals)], mark);
          } catch (error) {
            throw unknownSyntax(code, error);
          }
          context.declare(source, true, around);
          return source.code;
        };
      },
      /**
       * The callee of a call: a value read off the scope object would get it as `this`. `optional`:
       * nothing is called when there is none.
       */
      k(callee: unknown, name: string, optional?: number): unknown {
        const absent = callee === undefined || callee === null;
        const kept = typeof callee === 'function' || (optional && absent);
        return kept ? callee : notCallable(name);
      },
      /** A caught error. */
      m: restoreMessage,
      v(): void {
        context.#typeof = true;
      },
      y(type: string): string {
        context.#typeof = false;
        return type;
      },
      /** The object of a `.constructor` read: the realm's `Function` there is the context's. */
      o(...values: unknown[]): unknown {
        const value = values[values.length - 1];
        const kind = functionKind(value);
        return kind < 0 ? value : { constructor: context.#builtins.functions[kind] };
      },
    };
  }
}

/** V8's error of a write it refuses in strict code, as this module is. */
function refusedWrite(object: Names, name: string): Error {
  try {
    object[name] = undefined;
  } catch (error) {
    return error as Error;
  }
  throw new Error(`unreachable: ${name} was written`);
}

const notDefined = (name: string) => new ReferenceError(`${name} is not defined`);
const uninitialised = (name: string) =>
  new ReferenceError(`Cannot access '${name}' before initialization`);
const redeclared = (name: string) =>
  new SyntaxError(`Identifier '${name}' has already been declared`);

const RECORD = PREFIX;
/** What a script's helpers and code see, in {@link ScopeContext} terms; the runner's parameters. */
export const RUNNER_NAMES = {
  record: RECORD,
  sandbox: `${PREFIX}o`,
  inner: `${PREFIX}i`,
  lexicals: `${PREFIX}x`,
  uninitialised: `${PREFIX}z`,
  /** Kept by every closure of the script: the columns live as long. */
  columns: `${PREFIX}k`,
  code: `${PREFIX}q`,
  import: `${PREFIX}j`,
} as const;

/** The function a script uses `name` through: property reads the engine can cache, no proxy. */
export function helperSource(kind: HelperKind, name: string, quoted: boolean): string {
  const { sandbox, inner, lexicals, uninitialised: hole } = RUNNER_NAMES;
  const helper = `${PREFIX}${kind}_${name}`;
  const key = JSON.stringify(name);
  // The variable of a quoted name must not keep a value the context has let go.
  const drop = quoted ? `${name}=void 0;` : '';
  // Not a name the code may have, for `drop`.
  const value = `${PREFIX}v`;
  if (kind === 's')
    return `const ${helper}=${value}=>{${drop}if(!(${key} in ${lexicals})&&${key} in ${sandbox})${sandbox}.${name}=${value};else ${RECORD}.S(${key},${value},${helper});return ${value}};`;
  if (kind === 'S')
    return `const ${helper}=${value}=>{${drop}return ${RECORD}.A(${key},${value},${helper})};`;
  const missing = `${RECORD}.r(${key},${helper})`;
  const result = kind === 'c' ? `typeof v==="function"?v:${RECORD}.z(${key})` : 'v';
  return (
    `const ${helper}=()=>{let v;` +
    `if(${key} in ${lexicals}){v=${lexicals}.${name};if(v===${hole})${missing}}` +
    `else if(${key} in ${sandbox}){v=${sandbox}.${name};if(v===${sandbox})v=${RECORD}.G}` +
    `else if(${key} in ${inner})v=${inner}.${name};` +
    `${kind === 't' ? '' : `else ${missing};`}return ${result}};`
  );
}
