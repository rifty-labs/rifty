/**
 * What a `node …` argv starts (ADR-0155, ADR-0595): the terminal's `node` command, `spawn`,
 * `fork`, a `#!` line and a sh `exec` all ask here; each launcher maps a kind to what it can
 * start. The options themselves are the child's: it reads its `execArgv`, `NODE_OPTIONS` and
 * env files as it starts (`builtins/node-entry-options.ts`).
 */
import { NotImplementedError } from '@riftydev/io';
import { NODE_PROCESS_IDENTITY } from './builtins/machine-identity.ts';
import type { RunNodeEvalEntryOptions } from './builtins/node-entry.ts';
import { nodeOptionGap, parseNodeCommandLine } from './internal/node-command-line.ts';

export type NodeInvocation =
  /** Node prints it (`nodeInfoText`) and exits 0 before a program would start: no preload runs. */
  | { readonly kind: 'version' | 'v8Options' }
  /** Node refuses the line: `message` on stderr, exit 9. */
  | { readonly kind: 'usageError'; readonly message: string }
  | {
      readonly kind: 'eval';
      readonly source: string;
      readonly print: boolean;
      /**
       * No file and no source: the program is what stdin delivers (`source` is ''). On a
       * terminal stdin Node opens its REPL instead, for `-` and `-p` too: the launcher's gap.
       */
      readonly fromStdin?: true;
      readonly execArgv: readonly string[];
      readonly scriptArgs: readonly string[];
    }
  | {
      readonly kind: 'entry';
      readonly arg: string;
      readonly scriptArgs: readonly string[];
      /** The options before it as spelled; absent when none. */
      readonly execArgv?: readonly string[];
    };

/** What Node writes to stdout for it; V8's list without its first line, the processor's features. */
export async function nodeInfoText(kind: 'version' | 'v8Options'): Promise<string> {
  if (kind === 'version') return `${NODE_PROCESS_IDENTITY.version}\n`;
  return (await import('./node-cli-info/generated/v8-options.js')).default;
}

/** Why a launcher refuses a `fromStdin` program on a terminal. */
export const NODE_REPL_GAP =
  'node reading a terminal is an interactive REPL; give it a file, -e, or a program on stdin (a pipe or <)';

/**
 * Classify the args after `node`. Throws `NotImplementedError` naming the option for one whose
 * effect rifty cannot deliver.
 */
export function classifyNodeInvocation(args: readonly string[]): NodeInvocation {
  const { execArgv, positionals, values, error, gap } = parseNodeCommandLine(args);
  if (error !== null) return { kind: 'usageError', message: error };
  // Node's order, whatever the line's.
  // Of a started process (`node-entry.ts`): its arguments are what follows the first `--`, wherever that is.
  if (values.get('--run')) {
    const end = args.indexOf('--');
    const scriptArgs = end === -1 ? [] : args.slice(end);
    return { kind: 'eval', source: '', print: false, execArgv, scriptArgs };
  }
  if (values.get('--version') === true) return { kind: 'version' };
  if (values.get('--completion-bash') === true) throw nodeOptionGap('--completion-bash');
  if (values.get('--v8-options') === true) return { kind: 'v8Options' };
  if (gap !== null) throw nodeOptionGap(gap);
  // Node's runner asks its watcher which test file loaded what: `watch-mode.js` keeps no such record.
  if (values.get('--test') === true && values.get('--watch') === true)
    throw new NotImplementedError('node.option.--watch', 'node --test --watch');
  // Of a started process (`node-entry.ts`): help after its preloads, the runner of `--test`.
  if (values.get('--help') === true || values.get('--test') === true)
    return { kind: 'eval', source: '', print: false, execArgv, scriptArgs: positionals };
  const source = values.get('--eval') as string | undefined;
  const print = values.get('--print') === true;
  const [program, ...rest] = positionals;
  const stdin =
    source === undefined && (program === undefined || program === '' || program === '-');
  if (source === undefined && !stdin) {
    const entry = { kind: 'entry', arg: program as string, scriptArgs: rest } as const;
    // The watcher starts and names its program as typed; its `argv[1]` is the resolved path.
    if (values.get('--watch') === true)
      return { ...entry, execArgv: [...execArgv, '--', entry.arg] };
    return execArgv.length === 0 ? entry : { ...entry, execArgv };
  }
  // TODO(backlog: runtime-js/node-watch-program-on-stdin)
  if (values.get('--watch') === true)
    throw new NotImplementedError(
      'node.option.--watch',
      'node --watch without a program file: a program on stdin is not watched',
    );
  return {
    kind: 'eval',
    source: source ?? '',
    print,
    ...(stdin ? { fromStdin: true } : {}),
    execArgv,
    scriptArgs: positionals,
  };
}

/** The entry options of a classified or launched eval. */
export function nodeEvalEntryOptions(launch: {
  readonly source: string;
  readonly fromStdin?: true;
  readonly print: boolean;
}): Omit<RunNodeEvalEntryOptions, 'vfs' | 'cwd' | 'twinSubstitution'> {
  return {
    kind: 'eval',
    source: launch.source,
    ...(launch.fromStdin === undefined ? {} : { fromStdin: launch.fromStdin }),
    print: launch.print,
    esModule: true,
  };
}
