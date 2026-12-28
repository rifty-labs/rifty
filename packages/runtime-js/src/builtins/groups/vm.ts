import { type BuiltinGroup, registerBuiltins } from '@riftydev/io';
import { groupHooks } from '../../internal/group-hooks.ts';
import { vmModule } from '../vm/group.ts';
import { ensureVmEngineReady } from '../vm/quickjs-loader.ts';

export const vmBuiltins: BuiltinGroup = {
  capability: 'vm',
  builtins: {},
  install() {
    // The group the public entries register: a realm with both keeps its `vm`.
    registerBuiltins([vmModule]);
    groupHooks.loadQuickjs = ensureVmEngineReady;
  },
};
