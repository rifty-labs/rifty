/**
 * Builtin groups for capabilities a worker entry leaves out (ADR-0621). An entry lists one in place
 * of the group it does not carry: the modules import and link Node's export names; a member that
 * is a function in Node reads as a stand-in whose call and `new` throw `NotImplementedError`
 * naming the module, the member and the capability to add; any other member throws on read. None
 * of the left-out group's code is imported here. Names: `generated/node-builtin-exports.ts`. Node's
 * fetch globals by the same rule: `fetchAbsent`; Node's web streams, a module and its globals:
 * `webStreamsAbsent`.
 */
import {
  type BuiltinGroup,
  connectHttpTls,
  loadBuiltin,
  readLinesInterface,
  registerHttpTls,
  registerReadLines,
  registerWebStreams,
  webStreams,
} from './builtin-registry.ts';
import { NotImplementedError } from './errors.ts';
import {
  childProcessExports,
  childProcessFunctions,
  fetchGlobals,
  fetchGlobalsFunctions,
  httpCommonExports,
  httpCommonFunctions,
  httpExports,
  httpFunctions,
  httpsExports,
  httpsFunctions,
  netExports,
  netFunctions,
  readlineExports,
  readlineFunctions,
  readlinePromisesExports,
  readlinePromisesFunctions,
  sqliteExports,
  sqliteFunctions,
  streamWebExports,
  streamWebFunctions,
  vmExports,
  vmFunctions,
  wasiExports,
  wasiFunctions,
  webStreamsMembers,
  webStreamsMembersFunctions,
  workerThreadsExports,
  workerThreadsFunctions,
  zlibExports,
  zlibFunctions,
  zlibHidden,
  zlibReadOnly,
} from './generated/node-builtin-exports.ts';
import { httpExchange, registerHttpExchange, registerLoopbackWebSocket } from './loopback.ts';
import { refuseWebStreams } from './streams/host.ts';

// Captured at load: the factory runs at a guest's first require, after it may have replaced them.
const defineProperty = Object.defineProperty;
const apply = Reflect.apply;
// Read by the first group made, at load too: a top-level read of it a bundler keeps in every entry.
let bind: typeof Function.prototype.bind;

/** Generated: `[length, flags, name (null: the key), statics]`; flags 1 constructor, 2 accessor
 * member, 4 read-only `prototype`, 8 async, 16 returns a promise, 32 the promise carries Node's
 * `child`; a static `[key ('@@x': Symbol.for('x')), attrs, 0 | shape]`. */
type Shape = readonly [number, number, (string | null)?, (readonly [string, number, 0 | Shape])[]?];

/** A member's or a static's plan, made at load: the factory reads only own fields and indexes. */
interface Member {
  readonly key: string | symbol;
  readonly feature: string;
  readonly writable: boolean;
  readonly enumerable: boolean;
  readonly configurable: boolean;
  /** Not a function in Node: its read throws. */
  readonly fn: Fn | null;
  /** Module level: the index of the earlier name holding the same function in Node, else -1. */
  readonly alias: number;
  readonly accessor: boolean;
}

interface Fn {
  readonly length: number;
  readonly name: string;
  readonly construct: boolean;
  readonly async: boolean;
  /** Node's call gives a promise, a failure as its rejection (`fetch`, `vm.measureMemory`). */
  readonly promise: boolean;
  /** Its promise has an own `child` in Node (`exec`'s, `execFile`'s custom promisified form). */
  readonly child: boolean;
  readonly statics: readonly Member[];
}

function plan(shape: Shape, key: string, feature: string): Fn {
  const flags = shape[1];
  const statics: Member[] = [];
  // Node's `prototype` right after `name`: not enumerable, not configurable, its read throws.
  if (flags & 1 && !(shape[3] ?? []).some((own) => own[0] === 'prototype'))
    statics.push(member('prototype', `${feature}.prototype`, !(flags & 4), 0, null, -1, false));
  for (const [own, attrs, value] of shape[3] ?? []) {
    const symbol = own.startsWith('@@') ? Symbol.for(own.slice(2)) : undefined;
    const sub = symbol ? `${feature}[${String(symbol)}]` : `${feature}.${own}`;
    const fn = value === 0 ? null : plan(value, own, sub);
    statics.push(member(symbol ?? own, sub, !!(attrs & 1), attrs, fn, -1, false));
  }
  return {
    length: shape[0],
    name: shape[2] ?? key,
    construct: !!(flags & 1),
    async: !!(flags & 8),
    promise: !!(flags & 16),
    child: !!(flags & 32),
    statics,
  };
}

function member(
  key: string | symbol,
  feature: string,
  writable: boolean,
  attrs: number,
  fn: Fn | null,
  alias: number,
  accessor: boolean,
): Member {
  return {
    key,
    feature,
    writable,
    enumerable: !!(attrs & 2),
    configurable: !!(attrs & 4),
    fn,
    alias,
    accessor,
  };
}

/**
 * A name whose read throws. A write through an heir defines the heir's own property, as over
 * Node's writable data property; over a read-only one it throws too.
 */
function defineThrowing(target: object, m: Member, use: () => never): void {
  function set(this: object, value: unknown): void {
    if (this === target || !m.writable) use();
    // Null-prototype descriptors: a guest's `Object.prototype.get`/`value` adds no field.
    defineProperty(this, m.key, {
      __proto__: null,
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    } as PropertyDescriptor);
  }
  defineProperty(target, m.key, {
    __proto__: null,
    get: use,
    set,
    enumerable: m.enumerable,
    configurable: m.configurable,
  } as PropertyDescriptor);
}

function thrower(feature: string, why: string): () => never {
  return () => {
    throw new NotImplementedError(feature, why);
  };
}

/**
 * Node's function as a stand-in: its `length`, `name`, `[[Construct]]` and own keys in Node's
 * order; call and `new` throw. Bound, so no own `prototype` comes with it: Node's is an object,
 * and its read throws as any non-function member's. Node's async function: an async arrow (no
 * `prototype` either), its call a promise rejected by name, as an async function throws. Node's
 * plain function whose call gives a promise (`fetch`, `vm.measureMemory`): its call and `new` a
 * promise rejected by name, never a throw (goal I5); the realm's own, an async arrow's, whatever a
 * guest makes `Promise`; where Node's promise has `child`, its read throws by name.
 */
function standIn(fn: Fn, feature: string, why: string): object {
  const use = thrower(feature, why);
  // Only Node's async or promise-giving function needs it.
  const rejects = fn.async || fn.promise ? async () => use() : use;
  // Node's promise carries `child` (`exec`'s): its read throws by name, as any member's.
  const refuses = fn.child
    ? () =>
        defineProperty(rejects(), 'child', {
          __proto__: null,
          get: use,
          enumerable: true,
          configurable: true,
        } as PropertyDescriptor)
    : rejects;
  const made = fn.async
    ? rejects
    : (apply(
        bind,
        fn.construct
          ? // biome-ignore lint/complexity/useArrowFunction: an arrow has no [[Construct]].
            function () {
              // An object: `new` gives it, as `new fetch()` gives Node's promise.
              return fn.promise ? refuses() : use();
            }
          : fn.promise
            ? () => refuses()
            : use,
        [undefined],
      ) as object);
  defineProperty(made, 'length', { __proto__: null, value: fn.length } as PropertyDescriptor);
  defineProperty(made, 'name', { __proto__: null, value: fn.name } as PropertyDescriptor);
  defineMembers(made, fn.statics, why);
  return made;
}

/** Indexed: a `for…of` would take the guest's array iterator. */
function defineMembers(target: object, members: readonly Member[], why: string): void {
  // No prototype: a store into it meets no guest-installed index setter.
  const made: Record<number, object> = { __proto__: null } as Record<number, object>;
  for (let i = 0; i < members.length; i++) {
    const m = members[i] as Member;
    if (m.fn === null) {
      defineThrowing(target, m, thrower(m.feature, why));
      continue;
    }
    const value = m.alias < 0 ? standIn(m.fn, m.feature, why) : (made[m.alias] as object);
    made[i] = value;
    if (m.accessor) {
      // Node's lazy accessor: a getter only, so a write fails as over Node's.
      defineProperty(target, m.key, {
        __proto__: null,
        get: () => value,
        enumerable: m.enumerable,
        configurable: m.configurable,
      } as PropertyDescriptor);
      continue;
    }
    defineProperty(target, m.key, {
      __proto__: null,
      value,
      writable: m.writable,
      enumerable: m.enumerable,
      configurable: m.configurable,
    } as PropertyDescriptor);
  }
}

/**
 * `modules`: per module, its space-separated export names; `functions`: per name, its JSON shape;
 * `hidden`: the own names Node does not enumerate (zlib's deprecated constants), not enumerable,
 * as in Node; `readOnly`: per name of both, Node's writability (`generated/node-builtin-exports.ts`).
 */
function absentBuiltins(
  capability: string,
  modules: Readonly<Record<string, readonly [string, string]>>,
  hidden: Readonly<Record<string, string>> = {},
  readOnly: Readonly<Record<string, string>> = {},
  install?: () => void,
): BuiltinGroup {
  bind ??= Function.prototype.bind;
  const builtins: Record<string, () => object> = {};
  for (const module of Object.keys(modules)) {
    const [exports, functions] = modules[module] as readonly [string, string];
    const last = hidden[module]?.split(' ') ?? [];
    const names = [...exports.split(' '), ...last];
    const flags = readOnly[module] ?? '';
    const shapes = JSON.parse(functions) as readonly (0 | string | Shape)[];
    const why = `node:${module} is not in this sandbox: add the '${capability}' capability`;
    const members: Member[] = [];
    names.forEach((key, i) => {
      const flag = flags[i] ?? 'w';
      const shape = shapes[i] ?? 0;
      const feature = `${module}.${key}`;
      const attrs = (i < names.length - last.length ? 2 : 0) | (flag !== 'f' ? 4 : 0);
      // An alias holds the earlier name's stand-in: Node's `net.Stream === net.Socket`.
      const alias = typeof shape === 'string' ? names.indexOf(shape) : -1;
      const fn =
        shape === 0
          ? null
          : alias >= 0
            ? (members[alias]?.fn ?? null)
            : plan(shape as Shape, key, feature);
      const accessor = typeof shape === 'object' && !!(shape[1] & 2);
      members.push(member(key, feature, flag === 'w', attrs, fn, alias, accessor));
    });
    builtins[module] = () => {
      const outer = {};
      defineMembers(outer, members, why);
      return outer;
    };
  }
  return install
    ? { builtins, install, absent: true, capability }
    : { builtins, absent: true, capability };
}

// One per group a worker entry may leave out, named as the group's file (`groups/<name>.ts`).
export const childProcessAbsent = /* @__PURE__ */ absentBuiltins('child-process', {
  child_process: [childProcessExports, childProcessFunctions],
});
export const workerThreadsAbsent = /* @__PURE__ */ absentBuiltins('worker-threads', {
  worker_threads: [workerThreadsExports, workerThreadsFunctions],
});
export const vmAbsent = /* @__PURE__ */ absentBuiltins('vm', { vm: [vmExports, vmFunctions] });
export const wasiAbsent = /* @__PURE__ */ absentBuiltins('wasi', {
  wasi: [wasiExports, wasiFunctions],
});
export const netAbsent = /* @__PURE__ */ absentBuiltins(
  'net',
  {
    net: [netExports, netFunctions],
    http: [httpExports, httpFunctions],
    https: [httpsExports, httpsFunctions],
    _http_common: [httpCommonExports, httpCommonFunctions],
  },
  {},
  {},
  installNetAbsent,
);
/** `tls.connect`, a loopback `fetch` and `WebSocket` are net's: without net they name net, as net's modules. */
function installNetAbsent(): void {
  registerLoopbackWebSocket(
    thrower('WebSocket.loopback', "node:net is not in this sandbox: add the 'net' capability"),
  );
  if (connectHttpTls === undefined)
    registerHttpTls(
      thrower('tls.connect', "node:net is not in this sandbox: add the 'net' capability"),
      thrower(
        'tls.createSecureContext',
        "node:net is not in this sandbox: add the 'net' capability",
      ),
    );
  if (httpExchange === undefined)
    registerHttpExchange(
      thrower('fetch.loopback', "node:net is not in this sandbox: add the 'net' capability"),
    );
}
export const sqliteAbsent = /* @__PURE__ */ absentBuiltins('sqlite', {
  sqlite: [sqliteExports, sqliteFunctions],
});
// No template literal: a bundler keeps one's substitutions (ToString may run code), unused or not.
export const zlibAbsent = /* @__PURE__ */ absentBuiltins(
  'zlib',
  { zlib: [zlibExports, zlibFunctions] },
  { zlib: zlibHidden },
  { zlib: zlibReadOnly },
);
export const readlineAbsent = /* @__PURE__ */ absentBuiltins(
  'readline',
  {
    readline: [readlineExports, readlineFunctions],
    'readline/promises': [readlinePromisesExports, readlinePromisesFunctions],
  },
  {},
  {},
  installReadlineAbsent,
);
/** Base's `FileHandle.readLines` is readline's (`registerReadLines`): without it, it names readline. */
function installReadlineAbsent(): void {
  if (readLinesInterface === undefined)
    registerReadLines(
      thrower(
        'FileHandle.readLines',
        "node:readline is not in this sandbox: add the 'readline' capability",
      ),
    );
}
export const webStreamsAbsent = /* @__PURE__ */ absentBuiltins(
  'web-streams',
  { 'stream/web': [streamWebExports, streamWebFunctions] },
  {},
  {},
  installWebStreamsAbsent,
);
const noWebStreams = "node:stream/web is not in this sandbox: add the 'web-streams' capability";
/** Its stand-ins in Node's web streams' place, unless the realm lists the group (it registers its own). */
function installWebStreamsAbsent(): void {
  if (webStreams === undefined)
    registerWebStreams({ install: installWebStreamGlobals, absent: true });
}
/**
 * At `installFetchGlobals`, once the realm's list is whole: each global `node:stream/web`'s own
 * stand-in, as Node's global is its export, defined as the group defines Node's; where their owner
 * stays, Blob's `stream` and each stream core's `toWeb`/`fromWeb` (made with a child's core too,
 * after guest code: planned here) stand-ins under Node's attributes.
 */
function installWebStreamGlobals(): void {
  bind ??= Function.prototype.bind;
  const module = loadBuiltin('stream/web') as Record<string, unknown>;
  const names = streamWebExports.split(' ');
  for (let i = 0; i < names.length; i++)
    defineProperty(
      globalThis,
      names[i] as string,
      {
        __proto__: null,
        value: module[names[i] as string],
        writable: true,
        configurable: true,
      } as PropertyDescriptor,
    );
  const paths = webStreamsMembers.split(' ');
  const shapes = JSON.parse(webStreamsMembersFunctions) as readonly Shape[];
  // `stream.<Class>.<method>` on each core; the rest from the realm's globals.
  const core: [string, string, string, Fn][] = [];
  for (let i = 0; i < paths.length; i++) {
    const keys = (paths[i] as string).split('.');
    const key = keys.pop() as string;
    const fn = plan(shapes[i] as Shape, key, paths[i] as string);
    if (keys[0] === 'stream') core.push([keys[1] as string, key, paths[i] as string, fn]);
    else {
      let owner: unknown = globalThis;
      for (const own of keys) owner = (owner as Record<string, unknown> | undefined)?.[own];
      if (owner !== undefined) refuseMember(owner as object, key, paths[i] as string, fn);
    }
  }
  refuseWebStreams((stream) => {
    for (let i = 0; i < core.length; i++) {
      // Indexed: destructuring would take the guest's array iterator.
      const m = core[i] as [string, string, string, Fn];
      refuseMember((stream as Record<string, object>)[m[0]] as object, m[1], m[2], m[3]);
    }
  });
}
/** A kept owner's function as a stand-in; each of these is a plain method in Node (and the host). */
function refuseMember(owner: object, key: string, feature: string, fn: Fn): void {
  defineProperty(owner, key, {
    __proto__: null,
    value: standIn(fn, feature, noWebStreams),
    writable: true,
    enumerable: true,
    configurable: true,
  } as PropertyDescriptor);
}

/**
 * Node's fetch globals in a realm whose entry leaves the `fetch` capability out (ADR-0621 §2 applied
 * to globals): each a stand-in with Node's shape, its call and `new` failing by name (`fetch`'s in
 * its promise, as Node's). Handed in place of runtime-js `nodeFetch`, assigned as it assigns Node's,
 * over the host's: none of the host's shows through. `absent`: a composition's check reads it (ADR-0622).
 */
export const fetchAbsent = /* @__PURE__ */ Object.assign(
  (target: object): void => {
    bind ??= Function.prototype.bind;
    const names = fetchGlobals.split(' ');
    const shapes = JSON.parse(fetchGlobalsFunctions) as readonly Shape[];
    const why = "Node's fetch is not in this sandbox: add the 'fetch' capability";
    for (let i = 0; i < names.length; i++) {
      const name = names[i] as string;
      const made = standIn(plan(shapes[i] as Shape, name, name), name, why);
      (target as Record<string, unknown>)[name] = made;
    }
    // Its class is undici's too, over fetch's modules.
    registerLoopbackWebSocket(thrower('WebSocket.loopback', why));
  },
  { absent: true } as const,
);
