/**
 * Builtin groups for capabilities a worker entry leaves out (ADR-0621). An entry lists one in place
 * of the group it does not carry: the modules import, link Node's export names, and every use throws
 * `NotImplementedError` naming the module, the member and the capability to add. None of the
 * left-out group's code is imported here. Names: `generated/node-builtin-exports.ts`.
 */
import type { BuiltinGroup } from './builtin-registry.ts';
import { NotImplementedError } from './errors.ts';
import {
  childProcessExports,
  httpExports,
  httpsExports,
  netExports,
  sqliteExports,
  vmExports,
  wasiExports,
  workerThreadsExports,
  zlibExports,
  zlibHidden,
  zlibReadOnly,
} from './generated/node-builtin-exports.ts';

// Captured at load: the factory runs at a guest's first require, after it may have replaced them.
const defineProperty = Object.defineProperty;

/**
 * Node's names, each an accessor whose get and set throw: no read yields a value Node would not give.
 * A write through an heir defines the heir's own property, as over Node's writable data property;
 * over a read-only one (`readOnly[i]` `r`, `f`) it throws too, and an `f` name is not configurable.
 */
function absentModule(
  module: string,
  names: readonly string[],
  hidden: number,
  readOnly: string,
  capability: string,
): object {
  const outer = {};
  // Indexed: a `for…of` would take the guest's array iterator.
  for (let i = 0; i < names.length; i++) {
    const name = names[i] as string;
    const use = (): never => {
      throw new NotImplementedError(
        `${module}.${name}`,
        `node:${module} is not in this sandbox: add the '${capability}' capability`,
      );
    };
    // In range only: past the end a string index reads the guest's `String.prototype`.
    const flag = i < readOnly.length ? readOnly[i] : 'w';
    function set(this: object, value: unknown): void {
      if (this === outer || flag !== 'w') use();
      // Null-prototype descriptors: a guest's `Object.prototype.get`/`value` adds no field.
      defineProperty(this, name, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      } as PropertyDescriptor);
    }
    const enumerable = i < names.length - hidden;
    defineProperty(outer, name, {
      __proto__: null,
      get: use,
      set,
      enumerable,
      configurable: flag !== 'f',
    } as PropertyDescriptor);
  }
  return outer;
}

/**
 * `modules`: per module, its space-separated export names; `hidden`: the own names Node does not
 * enumerate (zlib's deprecated constants), accessors too, not enumerable, as in Node; `readOnly`:
 * per name of both, Node's writability (`generated/node-builtin-exports.ts`).
 */
function absentBuiltins(
  capability: string,
  modules: Readonly<Record<string, string>>,
  hidden: Readonly<Record<string, string>> = {},
  readOnly: Readonly<Record<string, string>> = {},
): BuiltinGroup {
  const builtins: Record<string, () => object> = {};
  for (const module of Object.keys(modules)) {
    const last = hidden[module]?.split(' ') ?? [];
    const names = [...(modules[module] as string).split(' '), ...last];
    const flags = readOnly[module] ?? '';
    builtins[module] = () => absentModule(module, names, last.length, flags, capability);
  }
  return { builtins, absent: true };
}

// One per group a worker entry may leave out, named as the group's file (`groups/<name>.ts`).
export const childProcessAbsent = /* @__PURE__ */ absentBuiltins('child-process', {
  child_process: childProcessExports,
});
export const workerThreadsAbsent = /* @__PURE__ */ absentBuiltins('worker-threads', {
  worker_threads: workerThreadsExports,
});
export const vmAbsent = /* @__PURE__ */ absentBuiltins('vm', { vm: vmExports });
export const wasiAbsent = /* @__PURE__ */ absentBuiltins('wasi', { wasi: wasiExports });
export const netAbsent = /* @__PURE__ */ absentBuiltins('net', {
  net: netExports,
  http: httpExports,
  https: httpsExports,
});
export const sqliteAbsent = /* @__PURE__ */ absentBuiltins('sqlite', { sqlite: sqliteExports });
// No template literal: a bundler keeps one's substitutions (ToString may run code), unused or not.
export const zlibAbsent = /* @__PURE__ */ absentBuiltins(
  'zlib',
  { zlib: zlibExports },
  { zlib: zlibHidden },
  { zlib: zlibReadOnly },
);
