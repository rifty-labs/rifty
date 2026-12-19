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
} from './generated/node-builtin-exports.ts';

// Captured at load: the factory runs at a guest's first require, after it may have replaced them.
const defineProperty = Object.defineProperty;

/** Node's names, each an accessor whose get and set throw: no read yields a value Node would not give. */
function absentModule(module: string, names: readonly string[], capability: string): object {
  const outer = {};
  for (const name of names) {
    const use = (): never => {
      throw new NotImplementedError(
        `${module}.${name}`,
        `node:${module} is not in this sandbox: add the '${capability}' capability`,
      );
    };
    defineProperty(outer, name, { get: use, set: use, enumerable: true, configurable: true });
  }
  return outer;
}

/** `modules`: per module, its space-separated export names. */
function absentBuiltins(
  capability: string,
  modules: Readonly<Record<string, string>>,
): BuiltinGroup {
  const builtins: Record<string, () => object> = {};
  for (const module of Object.keys(modules)) {
    const names = (modules[module] as string).split(' ');
    builtins[module] = () => absentModule(module, names, capability);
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
