import type { BuiltinGroup } from '@riftydev/io';
import { groupHooks } from '../../internal/group-hooks.ts';
import vm from '../vm/index.ts';
import { ensureVmEngineReady } from '../vm/quickjs-loader.ts';

export const vmBuiltins: BuiltinGroup = {
  builtins: { vm: () => vm },
  install() {
    groupHooks.loadQuickjs = ensureVmEngineReady;
  },
};
