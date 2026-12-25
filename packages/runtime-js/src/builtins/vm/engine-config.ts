import { resolveVmEngineName } from './engine-name.ts';
import { quickjsEngine } from './quickjs-realm.ts';
import { scopeEngine } from './scope-engine-file.ts';
import type { VmEngine } from './types.ts';

export { resolveVmEngineName, setVmEngineOverride } from './engine-name.ts';

export function selectEngine(): VmEngine {
  return resolveVmEngineName() === 'quickjs' ? quickjsEngine : scopeEngine;
}
