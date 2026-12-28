import type { BuiltinGroup } from '@riftydev/io';
import { vmBuiltin } from './index.ts';

/** `node:vm` alone. `groups/vm.ts` adds the QuickJS loader; an isolate guest carries none. */
export const vmModule: BuiltinGroup = { builtins: { vm: vmBuiltin } };
