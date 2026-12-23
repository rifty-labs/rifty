/**
 * What a `node …` argv starts (ADR-0155, ADR-0595): the terminal's `node` command, `spawn`,
 * `fork`, a `#!` line and a sh `exec` all ask here; each launcher maps a kind to what it can
 * start. The options themselves are the child's: it reads its `execArgv`, `NODE_OPTIONS` and
 * env files as it starts (`builtins/node-entry-options.ts`).
 */
import { NODE_PROCESS_IDENTITY } from './builtins/machine-identity.ts';
import type { RunNodeEvalEntryOptions } from './builtins/node-entry.ts';
import {
  type NodeOptionValue,
  nodeOptionGap,
  parseNodeCommandLine,
} from './internal/node-command-line.ts';

export interface NodeInfoInvocation {
  readonly kind: 'info';
  readonly what: 'version' | 'v8Options' | 'help';
  /** The options given: `--help` marks the boolean ones. */
  readonly values: ReadonlyMap<string, NodeOptionValue>;
}

export type NodeInvocation =
  /** Node prints what it is and exits 0, no program run: `nodeInfoText`. */
  | NodeInfoInvocation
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

const INFO_OPTIONS = { version: '--version', v8Options: '--v8-options', help: '--help' } as const;

/** What Node writes to stdout for it; `columns`: a terminal stdout's width. */
export async function nodeInfoText(
  { what, values }: NodeInfoInvocation,
  columns: number | undefined,
): Promise<string> {
  if (what === 'version') return `${NODE_PROCESS_IDENTITY.version}\n`;
  const { helpText, v8OptionsText } = await import('./node-cli-info/text.ts');
  return what === 'help' ? helpText(values, columns) : v8OptionsText;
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
  for (const what of ['version', 'v8Options', 'help'] as const)
    if (values.get(INFO_OPTIONS[what]) === true) return { kind: 'info', what, values };
  if (gap !== null) throw nodeOptionGap(gap);
  const source = values.get('--eval') as string | undefined;
  const print = values.get('--print') === true;
  const [program, ...rest] = positionals;
  const stdin =
    source === undefined && (program === undefined || program === '' || program === '-');
  if (source === undefined && !stdin) {
    const entry = { kind: 'entry', arg: program as string, scriptArgs: rest } as const;
    return execArgv.length === 0 ? entry : { ...entry, execArgv };
  }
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
