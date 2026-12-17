import type { BuiltinGroup } from '@riftydev/io';
import { groupHooks } from '../../internal/group-hooks.ts';
import childProcess, {
  createChildProcessBuiltin,
  ensureExecSyncHandlerInstalled,
} from '../child_process.ts';

export const childProcessBuiltins: BuiltinGroup = {
  builtins: {
    // #26 PART B: install the execSync SAB handler on first require, not at startup.
    child_process: () => {
      ensureExecSyncHandlerInstalled();
      return childProcess;
    },
  },
  install() {
    groupHooks.childProcess = { module: childProcess, forLoader: createChildProcessBuiltin };
  },
};
