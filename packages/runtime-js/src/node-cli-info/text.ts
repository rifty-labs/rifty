/**
 * What `node --help` and `node --v8-options` print. Loaded on use only, never with a program:
 * half of it is V8's list. No import of io here: in the one-file isolate guest it would make io's
 * modules start late.
 */
import type { NodeOptionValue } from '../internal/node-command-line.ts';
import { aliases, options, types } from './generated/option-info.js';
import printHelp from './generated/print-help.js';

/** V8's own, but for its first line: the features of the machine's processor. */
export { default as v8OptionsText } from './generated/v8-options.js';

/** Node's `internal/main/print_help`, for a stdout of `columns` (undefined: no terminal). */
export function helpText(
  primordials: Readonly<Record<string, unknown>>,
  given: ReadonlyMap<string, NodeOptionValue>,
  columns: number | undefined,
): string {
  let text = '';
  const bindings: Readonly<Record<string, object>> = {
    options: { types },
    config: { hasIntl: true, hasSmallICU: false, hasNodeOptions: true },
  };
  const modules: Readonly<Record<string, object>> = {
    path: { delimiter: ':' },
    // Done by the entry that prints it: env files, `NODE_OPTIONS`, preloads.
    'internal/process/pre_execution': {
      prepareMainThreadExecution() {},
      markBootstrapComplete() {},
    },
    'internal/options': {
      getCLIOptionsInfo: () => ({ options: new Map(options), aliases: new Map(aliases) }),
      getOptionValue: (name: string) => given.get(name),
    },
    'internal/console/global': {
      log(line: string) {
        text = line;
      },
    },
  };
  printHelp(
    primordials,
    (id) => bindings[id],
    (id) => modules[id],
    { versions: { openssl: 'present' }, stdout: { columns } },
  );
  return text;
}
