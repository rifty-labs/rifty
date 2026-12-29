/**
 * Node's own command-line parser (`src/node_options-inl.h`) over its option table: the one
 * reader of a `node …` argv, `NODE_OPTIONS`, a fork's or a Worker's `execArgv`. Pure.
 */

import { NotImplementedError } from '@riftydev/io';
import { NODE_OPTIONS, NODE_OPTION_ALIASES, NODE_OPTION_IMPLIES } from './node-option-table.ts';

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
  /** Not among `values`: V8's own. */
  readonly exposeGc: boolean;
}

interface V8Argument {
  readonly token: string;
  readonly name: string;
}

interface Source {
  /** `NODE_OPTIONS`: Node allows fewer options there. */
  readonly environment: boolean;
  /** A Worker's own: an option of the whole process is not one of them, but V8's pass in its env. */
  readonly worker: boolean;
}

interface Accumulator {
  readonly values: Map<string, NodeOptionValue>;
  /** V8's options and names Node does not know. */
  readonly v8: V8Argument[];
  error: string | null;
  gap: string | null;
  readonly undelivered: Map<string, string>;
  exposeGc: boolean;
}

const INPUT_TYPES = ['module', 'commonjs', 'module-typescript', 'commonjs-typescript'];
/** Where only these values say what rifty does (`localhost` is 127.0.0.1, the one name it looks up). */
const DELIVERED: Readonly<Record<string, readonly string[]>> = {
  '--unhandled-rejections': ['throw'],
  '--dns-result-order': ['ipv4first', 'verbatim'],
};
const REJECTION_MODES = ['warn-with-error-codes', 'throw', 'strict', 'warn', 'none'];

/** A child has its parent's NODE_OPTIONS: from there `--watch` would start watchers without end (Node 24 does). */
const WATCHES = new Set(['--watch', '--watch-path']);

function read(
  args: readonly string[],
  source: Source,
  into: Accumulator,
): { readonly options: readonly string[]; readonly positionals: readonly string[] } {
  // What an alias expands to is read before the rest of the line.
  const synthetic: string[] = [];
  const options: string[] = [];
  let index = 0;
  const peek = (): string | undefined => synthetic[0] ?? args[index];
  const take = (): string | undefined => {
    if (synthetic.length > 0) return synthetic.shift();
    const token = args[index];
    if (token !== undefined) {
      index++;
      options.push(token);
    }
    return token;
  };
  const fail = (message: string): void => {
    into.error = message;
  };
  const imply = (name: string): void => {
    for (const implied of NODE_OPTION_IMPLIES.get(name) ?? []) into.values.set(implied, true);
  };

  while (into.error === null) {
    const next = peek();
    if (next === undefined || next.length < 2 || !next.startsWith('-')) break;
    if (next === '--') {
      if (source.environment) fail('-- is not allowed in NODE_OPTIONS');
      else if (synthetic.length > 0) synthetic.shift();
      else index++;
      break;
    }
    const token = take() as string;
    const equals = token.startsWith('--') ? token.indexOf('=') : -1;
    const spelled = equals === -1 ? token : token.slice(0, equals + 1);
    const plain = equals === -1 ? token : token.slice(0, equals);
    let name = plain.slice(0, 2) + plain.slice(2).replaceAll('_', '-');
    let negated = name.startsWith('--no-');
    if (negated) name = `--${name.slice(5)}`;

    let expansion = equals === -1 ? undefined : NODE_OPTION_ALIASES.get(`${name}=`);
    for (;;) {
      const operand = peek();
      if (operand !== undefined && operand !== '' && !operand.startsWith('-'))
        expansion ??= NODE_OPTION_ALIASES.get(`${name} <arg>`);
      expansion ??= NODE_OPTION_ALIASES.get(name);
      if (expansion === undefined) break;
      synthetic.unshift(...expansion.slice(1));
      const target = expansion[0] as string;
      if (target === name) break;
      name = target;
      expansion = undefined;
    }

    // V8 reads `--nolazy` as `--no-lazy`.
    const joined = name.replace(/^--no/u, '--');
    if (!NODE_OPTIONS.has(name) && NODE_OPTIONS.get(joined)?.type === 'v8') {
      name = joined;
      negated = true;
    }
    const option = NODE_OPTIONS.get(name);
    const v8 = option?.type.startsWith('v8') === true;
    const foreign =
      option === undefined || (source.worker && option.perProcess && !(source.environment && v8));
    if (source.environment && (foreign || !option.inNodeOptions)) {
      fail(`${spelled} is not allowed in NODE_OPTIONS`);
      break;
    }
    if (foreign) {
      into.v8.push({ token, name });
      continue;
    }
    const { type } = option;
    const boolean = type === 'bool' || type === 'bool+';
    if (negated && !boolean && !v8) {
      fail(`${token} is an invalid negation because it is not a boolean option`);
      break;
    }
    const asked = negated === (type === 'bool+');
    if (option.missing !== undefined) {
      const told = type === 'bool+' ? `--no-${name.slice(2)}` : name;
      if (asked) into.undelivered.set(told, option.missing);
      else into.undelivered.delete(told);
    } else if ((option.support === 'gap' || (source.environment && WATCHES.has(name))) && asked)
      into.gap ??= token;
    if (v8) {
      if (!source.worker) into.v8.push({ token, name });
      if (name === '--expose-gc') into.exposeGc = !negated;
      if (equals !== -1) into.values.set(name, token.slice(equals + 1));
      continue;
    }
    if (boolean) {
      into.values.set(name, !negated);
      if (!negated) imply(name);
      continue;
    }
    if (type === 'noop') continue;

    let value: string | undefined;
    if (equals !== -1) value = token.slice(equals + 1) || undefined;
    else {
      const operand = take();
      if (operand?.startsWith('\\-')) value = operand.slice(1);
      else if (operand?.startsWith('-') !== true) value = operand;
    }
    if (value === undefined) {
      fail(`${spelled} requires an argument`);
      break;
    }
    if (DELIVERED[name]?.includes(value) === false) into.gap ??= `${name}=${value}`;
    if (type === 'list') {
      const list = into.values.get(name) as readonly string[] | undefined;
      into.values.set(name, [...(list ?? []), value]);
    } else into.values.set(name, value);
    imply(name);
  }
  return { options, positionals: args.slice(index) };
}

/** Node's checks across options, then V8's reading of what Node handed on. */
function check({ values, v8 }: Accumulator, worker: boolean): string | null {
  const inputType = values.get('--input-type') as string | undefined;
  const rejections = values.get('--unhandled-rejections') as string | undefined;
  if (inputType !== undefined && !INPUT_TYPES.includes(inputType))
    return '--input-type must be "module","commonjs", "module-typescript" or "commonjs-typescript"';
  if (rejections !== undefined && !REJECTION_MODES.includes(rejections))
    return 'invalid value for --unhandled-rejections';
  const traced = values.get('--trace-require-module') as string | undefined;
  if (traced !== undefined && traced !== 'all' && traced !== 'no-node-modules')
    return 'invalid value for --trace-require-module';
  if (worker) return v8.length === 0 ? null : v8.map(({ token }) => token).join(', ');
  // Node names each at once.
  const found: string[] = [];
  const either = (one: string, other: string) => {
    if ((values.get(one) ?? false) !== false && (values.get(other) ?? false) !== false)
      found.push(`either ${one} or ${other} can be used, not both`);
  };
  either('--check', '--eval');
  if (values.get('--test') === true) {
    if (!['process', 'none', undefined].includes(values.get('--test-isolation') as string))
      found.push('invalid value for --test-isolation');
    either('--test', '--check');
    either('--test', '--eval');
    either('--test', '--interactive');
    if (values.has('--watch-path'))
      found.push('--watch-path cannot be used in combination with --test');
  }
  if (values.get('--watch') === true) {
    const beside = ['--check', '--eval', '--interactive', '--test-force-exit'].find(
      (name) => (values.get(name) ?? false) !== false,
    );
    if (beside !== undefined) either('--watch', beside);
  }
  return found.length === 0 ? null : found.join('\nnode: ');
}

/** V8's own report, and Node's of what V8 left: whole lines. */
function checkV8(v8: readonly V8Argument[]): string | null {
  const bad: string[] = [];
  let report = '';
  for (const [index, { token, name }] of v8.entries()) {
    const type = NODE_OPTIONS.get(name)?.type;
    const valid =
      type === undefined || (type === 'v8' ? !token.includes('=') : /=-?\d*$/u.test(token));
    if (valid) {
      if (type === undefined) bad.push(token);
      continue;
    }
    // V8 stops there: every flag after it stays unread, Node's own two included.
    report = `Error: illegal value for flag ${token} of type ${type === 'v8' ? 'bool' : type?.slice(3)}\n${
      type === 'v8' ? 'To set or unset a boolean flag, use --flag or --no-flag.\n' : ''
    }Try --help for options\n`;
    bad.push(
      ...v8.slice(index).map((argument) => argument.token),
      '--harmony-import-attributes',
      '--js-source-phase-imports',
    );
    break;
  }
  return bad.length === 0
    ? null
    : report + bad.map((token) => `node: bad option: ${token}\n`).join('');
}

/** `ParseNodeOptionsEnvVar`: split at spaces; `"` quotes, `\` escapes inside quotes. */
function splitNodeOptions(text: string): readonly string[] | string {
  const args: string[] = [];
  let quoted = false;
  let fresh = true;
  for (let index = 0; index < text.length; index++) {
    let char = text[index] as string;
    if (char === '\\' && quoted) {
      index++;
      if (index === text.length) return 'invalid value for NODE_OPTIONS (invalid escape)\n';
      char = text[index] as string;
    } else if (char === ' ' && !quoted) {
      fresh = true;
      continue;
    } else if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (fresh) args.push(char);
    else args[args.length - 1] += char;
    fresh = false;
  }
  return quoted ? 'invalid value for NODE_OPTIONS (unterminated string)\n' : args;
}

function readEnvironment(text: string, worker: boolean, into: Accumulator): void {
  const args = splitNodeOptions(text);
  if (typeof args === 'string') into.error = args;
  else read(args, { environment: true, worker }, into);
}

function accumulator(): Accumulator {
  return {
    values: new Map(),
    v8: [],
    error: null,
    gap: null,
    undelivered: new Map(),
    exposeGc: false,
  };
}

/** `node <args>` under `NODE_OPTIONS=<nodeOptions>`: the environment's options first. */
export function parseNodeCommandLine(
  args: readonly string[],
  nodeOptions?: string,
): NodeCommandLine {
  const into = accumulator();
  if (nodeOptions) readEnvironment(nodeOptions, false, into);
  const { options, positionals } = read(args, { environment: false, worker: false }, into);
  const error = into.error ?? check(into, false);
  return {
    execArgv: options,
    positionals,
    values: into.values,
    error: error === null ? checkV8(into.v8) : `node: ${error}\n`,
    gap: into.gap,
    undelivered: into.undelivered,
    exposeGc: into.exposeGc,
  };
}

/** A Worker's own `execArgv`; `error` is what its constructor's message lists. */
export function parseWorkerExecArgv(args: readonly string[]): NodeCommandLine {
  const into = accumulator();
  const { options } = read(args, { environment: false, worker: true }, into);
  return { ...into, execArgv: options, positionals: [], error: into.error ?? check(into, true) };
}

/** A Worker's own `env.NODE_OPTIONS`, where it is not its parent's. */
export function parseWorkerNodeOptions(
  text: string,
): Pick<NodeCommandLine, 'error' | 'gap' | 'undelivered'> {
  const into = accumulator();
  readEnvironment(text, true, into);
  return { ...into, error: into.error ?? check(into, true) };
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
