/**
 * `vm` engine selector. Precedence: explicit override > `__RIFTY_VM_ENGINE`
 * (process.env then globalThis) > default. Default is `quickjs` (the real-realm
 * engine) since ADR-0142; ADR-0383 selects rewrite for the no-COI toolchain realm.
 *
 * PROCESS-GLOBAL by design (ADR-0142 §1): the engine is re-resolved per op from this
 * process-level state (set once at boot via the `vmEngine` host option / env), NOT
 * bound per-context — a ContextObject carries no engine identity. Flipping the
 * selection mid-process between a context's createContext and its runs is therefore
 * unsupported (the run would silently re-contextify under the other engine).
 */

import { browserGlobals } from '@riftydev/io/internal/primitives';
import { groupHooks } from '../../internal/group-hooks.ts';
import { isSandboxToolchainRealm } from '../../internal/sandbox-toolchain-realm.ts';

/** Bootstrap-global key carrying the QuickJS `.wasm` URL (playground/host). */
export const QUICKJS_WASM_URL_ENV = '__RIFTY_QUICKJS_WASM_URL' as const;

let override: 'quickjs' | 'rewrite' | undefined;

export function setVmEngineOverride(name: 'quickjs' | 'rewrite' | undefined): void {
  override = name;
}

export function resolveVmEngineName(): 'quickjs' | 'rewrite' {
  if (override) return override;
  if (typeof process !== 'undefined' && process.env?.__RIFTY_VM_ENGINE) {
    const e = process.env.__RIFTY_VM_ENGINE;
    if (e === 'quickjs' || e === 'rewrite') return e;
  }
  const g = (browserGlobals() as unknown as Record<string, unknown>).__RIFTY_VM_ENGINE;
  if (g === 'quickjs' || g === 'rewrite') return g;
  return isSandboxToolchainRealm() ? 'rewrite' : 'quickjs'; // ADR-0383 tier exception.
}

/** Before the program runs: the selected engine's code, where this realm carries `node:vm`. */
export function loadSelectedVmEngine(): Promise<unknown> | undefined {
  return resolveVmEngineName() === 'quickjs' ? groupHooks.loadQuickjs?.() : undefined;
}
