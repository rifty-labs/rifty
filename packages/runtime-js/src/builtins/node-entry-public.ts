/** `@riftydev/runtime-js/builtins/node-entry`: a host's entry, every builtin runtime-js has registered. */
import { ensureRuntimeJsBuiltinsRegistered } from './index.ts';
import { type RunNodeEntryOptions, runNodeEntry as run } from './node-entry.ts';

export {
  parseBinLauncherTarget,
  type RunNodeEntryOptions,
  type RunNodeEvalEntryOptions,
  type RunNodeProgramEntryOptions,
} from './node-entry.ts';

export function runNodeEntry(opts: RunNodeEntryOptions): Promise<void> {
  ensureRuntimeJsBuiltinsRegistered();
  return run(opts);
}
