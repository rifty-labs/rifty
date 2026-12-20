/**
 * The stock no-COI owner's program module: every builtin group, in `module.builtinModules`' order
 * (ADR-0616 §6), and the shell. Its entry's composition loads it (ADR-0622).
 */
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { baseBuiltins } from '@riftydev/runtime-js/internal/builtins/base';
import { childProcessBuiltins } from '@riftydev/runtime-js/internal/builtins/child-process';
import { vmBuiltins } from '@riftydev/runtime-js/internal/builtins/vm';
import { wasiBuiltins } from '@riftydev/runtime-js/internal/builtins/wasi';
import { workerThreadsBuiltins } from '@riftydev/runtime-js/internal/builtins/worker-threads';
import { zlibBuiltins } from '@riftydev/runtime-js/internal/builtins/zlib';
import { install as installProgram } from './no-coi-owner-program.ts';
import { installProjectShell } from './no-coi-project-shell.ts';

export function install() {
  return installProgram({
    builtins: [
      baseBuiltins,
      childProcessBuiltins,
      workerThreadsBuiltins,
      vmBuiltins,
      wasiBuiltins,
      zlibBuiltins,
      netBuiltins,
    ],
    installShell: installProjectShell,
  });
}
