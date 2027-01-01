import { NotImplementedError, realmRecord } from '@riftydev/io';
import { installToStringMask, maskSource } from '../builtins/host-async-hold.ts';
import {
  HostFunction,
  REALM_FUNCTION_KEY,
  type RealmFunctionRecord,
  realmFunctionRecord,
} from '../internal/host-function.ts';
import { type FunctionKind, routeConstructor } from './function-import-routing.ts';

const { defineProperty, getPrototypeOf, setPrototypeOf } = Object;

async function refuseImport(): Promise<never> {
  throw new NotImplementedError(
    'module-loader.function-constructor-passed',
    'import() in source built through a Function constructor that was passed, aliased or reached other than `new Function(…)`/`Function(…)` written in a module: rifty routes import() only from the module whose code names `Function` at the call, so write `new Function(…)` in the module that needs the import',
  );
}

/**
 * Makes the realm's `Function` and every function's `.constructor` rifty's (ADR-0641), once: a
 * guest reaches one value however it spells it, and `import()` in source built through it rejects
 * by name when it runs, never reaching the engine's own `import()`. Everything else is the
 * engine's: reads, calls, and a guest's assignment to `globalThis.Function`.
 * Called by the owner of a Worker that runs guest programs, before the first; never by the loader
 * or `runNodeEntry`, which an embedder may use in a page of its own. The isolate guest never calls
 * it: its host ends the run by name at the engine's `import()` itself.
 */
export function installRealmFunction(): void {
  if (realmFunctionRecord() !== undefined) return;
  const route = (target: FunctionConstructor, kind: FunctionKind): FunctionConstructor => {
    const routed = routeConstructor(
      target,
      kind,
      refuseImport,
      'a passed Function',
      undefined,
      false,
    );
    maskSource(routed, target);
    return routed;
  };
  installToStringMask({ Function: HostFunction });
  const shared = route(HostFunction, 'function');
  const record: RealmFunctionRecord = { host: HostFunction, shared };
  defineProperty(realmRecord, REALM_FUNCTION_KEY, { value: record });
  // A value-only descriptor keeps each property's own attributes.
  defineProperty(globalThis, 'Function', { value: shared });
  defineProperty(HostFunction.prototype, 'constructor', { value: shared });
  const kinds: readonly (readonly [FunctionKind, object])[] = [
    ['async function', async () => {}],
    ['function*', function* () {}],
    ['async function*', async function* () {}],
  ];
  for (const [kind, sample] of kinds) {
    const prototype = getPrototypeOf(sample) as { constructor: FunctionConstructor };
    const target = prototype.constructor;
    setPrototypeOf(target, shared);
    defineProperty(prototype, 'constructor', { value: route(target, kind) });
  }
}

/** The global `Function` a guest's in-place call runs: the engine's, or what the guest assigned. */
export function guestFunction(): FunctionConstructor {
  // As the engine for a free name whose global was deleted.
  if (!('Function' in globalThis)) throw new ReferenceError('Function is not defined');
  const { Function: current } = globalThis;
  const installed = realmFunctionRecord()?.shared ?? HostFunction;
  return current === installed ? HostFunction : current;
}
