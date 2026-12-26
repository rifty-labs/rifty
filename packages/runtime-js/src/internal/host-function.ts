/**
 * The engine's own `Function`. Once a guest loads, `globalThis.Function` is rifty's
 * (`module-loader/realm-function.ts`, ADR-0641), and the guest may replace that one: code rifty
 * compiles takes this. A second runtime-js copy in the realm finds the first copy's record.
 */
import { existingRealmRecord } from '@riftydev/io';

export interface RealmFunctionRecord {
  readonly host: FunctionConstructor;
  /** The `globalThis.Function` rifty installed. */
  readonly shared: FunctionConstructor;
}

export const REALM_FUNCTION_KEY: unique symbol = Symbol.for('rifty.realm-function') as never;

export function realmFunctionRecord(): RealmFunctionRecord | undefined {
  const record = existingRealmRecord() as
    | { [REALM_FUNCTION_KEY]?: RealmFunctionRecord }
    | undefined;
  return record?.[REALM_FUNCTION_KEY];
}

export const HostFunction: FunctionConstructor = realmFunctionRecord()?.host ?? Function;
