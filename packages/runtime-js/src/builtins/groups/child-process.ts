import type { BuiltinGroup } from '@riftydev/io';
import { getKernelHandlers } from '@riftydev/kernel/internal';
import { groupHooks, kernelWorkers } from '../../internal/group-hooks.ts';
import childProcess, { createChildProcessBuiltin, processCommandIo } from '../child_process.ts';

export const childProcessBuiltins: BuiltinGroup = {
  builtins: {
    // #26 PART B: register the execSync handler on first require, not at startup. Its code may come
    // later, with the node-entry worker URL.
    child_process: () => {
      getKernelHandlers().register('execSync', (payload, caller) =>
        kernelWorkers().answerExecSync(payload, caller),
      );
      return childProcess;
    },
  },
  install() {
    groupHooks.childProcess = {
      module: childProcess,
      forLoader: createChildProcessBuiltin,
      commandIo: processCommandIo,
    };
  },
};
