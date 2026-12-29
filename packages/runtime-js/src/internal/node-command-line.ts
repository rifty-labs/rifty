/**
 * What a `node …` argv, `NODE_OPTIONS`, a fork's or a Worker's `execArgv` say. A line without options
 * is read here; the parser and Node's option table are `node-options.js`, read by the first other one.
 */

import { NotImplementedError } from '@riftydev/io';
import { nodeOptionsFile } from './node-options/index.ts';

export type NodeOptionValue = string | boolean | readonly string[];

export interface NodeCommandLine {
  /** The options as spelled (`process.execArgv`): without `--`, without NODE_OPTIONS. */
  readonly execArgv: readonly string[];
  /** What follows the options: the program, then its arguments. */
  readonly positionals: readonly string[];
  /** Given options by Node's full name. */
  readonly values: ReadonlyMap<string, NodeOptionValue>;
  /** What Node writes to stderr before it exits 9; a Worker's `execArgv` fault. */
  readonly error: string | null;
  /** The first given option whose effect rifty cannot deliver, as spelled. */
  readonly gap: string | null;
  /** The options that asked for what the program runs without, and what that is. */
  readonly undelivered: ReadonlyMap<string, string>;
}

/** As Node's parser: a first word of one letter, or without `-`, is the program. */
const hasOptions = (args: readonly string[]): boolean =>
  args.length > 0 && (args[0] as string).length > 1 && (args[0] as string)[0] === '-';

const withoutOptions = (positionals: readonly string[]): NodeCommandLine => ({
  execArgv: [],
  positionals,
  values: new Map(),
  error: null,
  gap: null,
  undelivered: new Map(),
});

/** `node <args>` under `NODE_OPTIONS=<nodeOptions>`: the environment's options first. */
export function parseNodeCommandLine(
  args: readonly string[],
  nodeOptions?: string,
): NodeCommandLine {
  if (!nodeOptions && !hasOptions(args)) return withoutOptions(args.slice());
  return nodeOptionsFile().parseNodeCommandLine(args, nodeOptions);
}

/** A Worker's own `execArgv`; `error` is what its constructor's message lists. */
export function parseWorkerExecArgv(args: readonly string[]): NodeCommandLine {
  return hasOptions(args) ? nodeOptionsFile().parseWorkerExecArgv(args) : withoutOptions([]);
}

/** A Worker's own `env.NODE_OPTIONS`, where it is not its parent's. */
export function parseWorkerNodeOptions(
  text: string,
): Pick<NodeCommandLine, 'error' | 'gap' | 'undelivered'> {
  return nodeOptionsFile().parseWorkerNodeOptions(text);
}

/** Node would change something here that rifty cannot: said by the option's name, not dropped. */
export function nodeOptionGap(option: string): NotImplementedError {
  return new NotImplementedError(
    `node.option.${option.split('=', 1)[0]}`,
    `node ${option}: rifty cannot deliver what this option changes`,
  );
}

/** V8 coverage is per Node process. A launcher such as c8 prints the error's stack. */
export function refuseNodeCoverage(env: Record<string, string | undefined>): void {
  if (!env.NODE_V8_COVERAGE) return;
  const gap = new NotImplementedError(
    'NODE_V8_COVERAGE',
    'V8 coverage is unavailable here, run without c8',
  );
  gap.stack = gap.toString();
  throw gap;
}
