import type { BuiltinGroup } from '@riftydev/io';
import { getKernelHandlers } from '@riftydev/kernel/internal';
import { groupHooks, kernelWorkers } from '../../internal/group-hooks.ts';
import childProcess, { createChildProcessBuiltin } from '../child_process.ts';
import { syncMirror } from '../fs-sync-mirror.ts';

export const childProcessBuiltins: BuiltinGroup = {
  builtins: {
    // #26 PART B: register the execSync handler on first require, not at startup. Its code may come
    // later, with the node-entry worker URL.
    child_process: () => {
      // Held: it answers a live child's execSync also once this program is dead.
      const files = syncMirror();
      getKernelHandlers().register('execSync', (payload, caller) =>
        kernelWorkers().answerExecSync(files, payload, caller),
      );
      return childProcess;
    },
  },
  install() {
    groupHooks.childProcess = { module: childProcess, forLoader: createChildProcessBuiltin };
  },
};
