/**
 * `vm` engine selector. Precedence: explicit override > `__RIFTY_VM_ENGINE`
 * (process.env then globalThis) > default, which is `host`, the page's own engine (ADR-0674).
 *
 * PROCESS-GLOBAL by design (ADR-0142 §1): the engine is re-resolved per op from this
 * process-level state (set once at boot via the `vmEngine` host option / env), NOT
 * bound per-context — a ContextObject carries no engine identity. Flipping the
 * selection mid-process between a context's createContext and its runs is therefore
 * unsupported (the run would silently re-contextify under the other engine).
 */

import { browserGlobals } from '@riftydev/io/internal/primitives';
import { groupHooks } from '../../internal/group-hooks.ts';
import { unsupportedVmEngine } from '../../internal/worker-vm-engine.ts';
import type { VmEngineName } from '../../protocol.ts';

/** Bootstrap-global key carrying the QuickJS `.wasm` URL (playground/host). */
export const QUICKJS_WASM_URL_ENV = '__RIFTY_QUICKJS_WASM_URL' as const;

let override: string | undefined;

/** A child of the no-COI toolchain takes its parent's selection as it stands, known or not. */
export function setVmEngineOverride(name: string | undefined): void {
  override = name;
}

function environmentName(): string | undefined {
  const fromEnv = typeof process === 'undefined' ? undefined : process.env?.__RIFTY_VM_ENGINE;
  const name =
    fromEnv || (browserGlobals() as unknown as Record<string, unknown>).__RIFTY_VM_ENGINE;
  return name ? String(name) : undefined;
}

/** As selected: a name rifty does not know stops only a program that uses a context or `Script`. */
export function selectedVmEngineName(): string {
  return override || environmentName() || 'host';
}

function known(name: string): VmEngineName {
  if (name === 'quickjs' || name === 'host') return name;
  throw unsupportedVmEngine(name);
}

export function resolveVmEngineName(): VmEngineName {
  // The override wins over a known name, it does not hide an unknown one.
  known(environmentName() ?? 'host');
  return known(selectedVmEngineName());
}

/** Before the program runs: the selected engine's code, where this realm carries `node:vm`. */
export function loadSelectedVmEngine(): Promise<unknown> | undefined {
  return selectedVmEngineName() === 'quickjs' ? groupHooks.loadQuickjs?.() : undefined;
}
