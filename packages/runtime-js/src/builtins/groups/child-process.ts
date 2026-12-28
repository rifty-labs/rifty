import type { BuiltinGroup } from '@riftydev/io';
import { getKernelHandlers } from '@riftydev/kernel/internal';
import { groupHooks, kernelWorkers } from '../../internal/group-hooks.ts';
import { SYNC_CHILD } from '../../ipc/sync-child-frame.ts';
import childProcess, { createChildProcessBuiltin, processCommandIo } from '../child_process.ts';

export const childProcessBuiltins: BuiltinGroup = {
  capability: 'child-process',
  builtins: {
    // #26 PART B: register the execSync handler on first require, not at startup. Its code may come
    // later, with the node-entry worker URL.
    child_process: () => {
      getKernelHandlers().register(
        SYNC_CHILD,
        (payload, caller) => kernelWorkers().answerExecSync(payload, caller),
        { decodeBinaryRequest: (bytes) => bytes.slice() },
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
