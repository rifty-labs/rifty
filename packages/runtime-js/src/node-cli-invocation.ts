/**
 * The one parser of a `node …` argv (ADR-0155, ADR-0595): the terminal's `node`
 * command and `child_process.spawn('node', …)` classify the same tokens the
 * same way; each launcher then maps a kind to what it can start or a named
 * refusal. Only a non-flag argument becomes an entry path.
 */
import type { RunNodeEvalEntryOptions } from './builtins/node-entry.ts';

/**
 * Classification of a `node …` argv (ADR-0155 + frictionless-first-poke). The
 * old handler absolutized `args[0]` blindly, so `node --version` and every
 * `node -e "…"` became `/workspace/--version` → MODULE_NOT_FOUND. Now a leading
 * flag is parsed first: only a non-flag arg becomes an entry path.
 */
export type NodeInvocation =
  | { readonly kind: 'version' }
  | { readonly kind: 'usageError'; readonly message: string }
  | { readonly kind: 'badOption'; readonly flag: string }
  | { readonly kind: 'evalModulePrintError' }
  | { readonly kind: 'evalTypeScript' }
  | { readonly kind: 'preloadContext' }
  | { readonly kind: 'printProgram' }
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
      /** Leading `-r`/`--require`/`-C`/`--conditions` tokens (ADR-0449); absent when none. */
      readonly execArgv?: readonly string[];
    };

/** Why a launcher refuses a `fromStdin` program on a terminal. */
export const NODE_REPL_GAP =
  'node reading a terminal is an interactive REPL; give it a file, -e, or a program on stdin (a pipe or <)';

function isEvalOption(arg: string | undefined): boolean {
  return (
    arg === '-e' ||
    arg === '--eval' ||
    arg === '-p' ||
    arg === '--print' ||
    arg === '-pe' ||
    arg?.startsWith('--eval=') === true ||
    arg?.startsWith('--print=') === true
  );
}

/** `node`, `node -`, `node -p`: the program arrives on stdin; `-` stays in `process.argv`. */
function stdinProgram(
  print: boolean,
  execArgv: readonly string[],
  scriptArgs: readonly string[],
): NodeInvocation {
  return { kind: 'eval', source: '', print, fromStdin: true, execArgv, scriptArgs };
}

function argsAfterOptionalTerminator(args: readonly string[], start: number): readonly string[] {
  return args.slice(args[start] === '--' ? start + 1 : start);
}

const INPUT_TYPES: readonly string[] = [
  'commonjs',
  'module',
  'commonjs-typescript',
  'module-typescript',
];
const isPrintOption = (arg: string) =>
  arg === '-p' || arg === '--print' || arg.startsWith('--print=');
const takesOperand = (arg: string) =>
  /^(?:-e|--eval|-pe|-r|--require|--import|-C|--conditions)$/u.test(arg);

/**
 * Node reads `--input-type` anywhere among its options, the last one wins. `rest`: the args
 * without it. `options`: how many leading args are options and their operands.
 */
function splitInputType(args: readonly string[]): {
  readonly inputType?: string;
  readonly usage?: string;
  readonly rest: readonly string[];
  readonly options: number;
} {
  const rest: string[] = [];
  let inputType: string | undefined;
  let at = 0;
  for (; at < args.length; at++) {
    const arg = args[at] as string;
    if (arg === '-' || arg === '--' || !arg.startsWith('-')) break;
    const next = args[at + 1];
    if (arg === '--input-type' || arg.startsWith('--input-type=')) {
      inputType = arg === '--input-type' ? next : arg.slice('--input-type='.length);
      if (arg === '--input-type') at++;
      if (!inputType || inputType.startsWith('-'))
        return { usage: `${arg} requires an argument`, rest, options: at };
      continue;
    }
    rest.push(arg);
    // `-e` takes an empty source; `-p` an optional, non-empty one.
    if (
      next !== undefined &&
      !next.startsWith('-') &&
      (takesOperand(arg) || (next !== '' && isPrintOption(arg)))
    ) {
      rest.push(next);
      at++;
    }
  }
  if (inputType !== undefined && !INPUT_TYPES.includes(inputType)) {
    const usage =
      '--input-type must be "module","commonjs", "module-typescript" or "commonjs-typescript"';
    return { usage, rest, options: at };
  }
  // What follows the options is no option's operand, whatever `--input-type` stood between.
  const program = args[at] === undefined || args[at] === '--' ? [] : ['--'];
  return {
    ...(inputType === undefined ? {} : { inputType }),
    rest: [...rest, ...program, ...args.slice(at)],
    options: at,
  };
}

/** Node keeps parsing options after the eval source until `--` or a non-option. */
function optionAfterSource(args: readonly string[], start: number): NodeInvocation | null {
  const next = args[start];
  if (next === undefined || next === '--' || next === '-' || !next.startsWith('-')) return null;
  return { kind: 'badOption', flag: next };
}

function evalUsageError(option: '-e' | '--eval' | '--eval=' | '-pe'): NodeInvocation {
  const reported = option === '-pe' ? '--eval' : option;
  return { kind: 'usageError', message: `node: ${reported} requires an argument\n` };
}

/**
 * Classify a `node` invocation from its argv (the args after `node`). Pure — the
 * handler maps each kind to an action (print version / run eval / bad-option /
 * spawn entry). Only a leading NON-flag arg is treated as an entry path.
 */
export function classifyNodeInvocation(args: readonly string[]): NodeInvocation {
  const startup: string[] = [];
  let index = 0;
  for (;;) {
    const token = args[index];
    if (token === '-r' || token === '--require' || token === '-C' || token === '--conditions') {
      const operand = args[index + 1];
      // An empty or missing operand keeps the classification below (usage / context gap).
      if (operand === undefined || operand === '') break;
      startup.push(token, operand);
      index += 2;
    } else if (
      (token?.startsWith('--require=') === true || token?.startsWith('--conditions=') === true) &&
      !token.endsWith('=')
    ) {
      startup.push(token);
      index++;
    } else if (token === '--experimental-import-meta-resolve') {
      startup.push(token);
      index++;
    } else break;
  }
  if (startup.length === 0) return classifyAfterStartupOptions(args);
  const rest = classifyAfterStartupOptions(args.slice(index));
  if (rest.kind === 'entry') return { ...rest, execArgv: startup };
  // An eval launch carries no preloads.
  if (rest.kind === 'eval' || rest.kind === 'printProgram') return { kind: 'preloadContext' };
  return rest;
}

function classifyAfterStartupOptions(args: readonly string[]): NodeInvocation {
  const { inputType, usage, rest, options } = splitInputType(args);
  if (usage !== undefined) return { kind: 'usageError', message: `node: ${usage}\n` };
  if (inputType !== undefined) {
    const nested = classifyAfterStartupOptions(rest);
    // Node runs a CommonJS file and ignores the option.
    if (nested.kind === 'entry') return { kind: 'badOption', flag: `--input-type=${inputType}` };
    if (nested.kind !== 'eval') return nested;
    if (inputType.startsWith('module') && nested.print) return { kind: 'evalModulePrintError' };
    if (inputType.endsWith('-typescript')) return { kind: 'evalTypeScript' };
    return { ...nested, execArgv: args.slice(0, options) };
  }
  const first = args[0];
  if (first === undefined || first === '' || first === '-') return stdinProgram(false, [], args);
  if (first === '--') {
    const entry = args[1];
    if (entry === undefined || entry === '' || entry === '-')
      return stdinProgram(false, [], args.slice(1));
    return { kind: 'entry', arg: entry, scriptArgs: args.slice(2) };
  }
  if (first === '-v' || first === '--version') return { kind: 'version' };

  if (first === '-e' || first === '--eval' || first === '-pe') {
    const source = args[1];
    if (source === undefined || source === '--') return evalUsageError(first);
    const option = optionAfterSource(args, 2);
    if (option !== null) return option;
    return {
      kind: 'eval',
      source,
      print: first === '-pe',
      execArgv: [first, source],
      scriptArgs: argsAfterOptionalTerminator(args, 2),
    };
  }

  if (first.startsWith('--eval=')) {
    const source = first.slice('--eval='.length);
    if (source === '') return evalUsageError('--eval=');
    const option = optionAfterSource(args, 1);
    if (option !== null) return option;
    return {
      kind: 'eval',
      source,
      print: false,
      execArgv: [first],
      scriptArgs: argsAfterOptionalTerminator(args, 1),
    };
  }

  if (isPrintOption(first)) {
    // `--print` is a flag: the next token is its source unless it is an option.
    const source = args[1];
    const fromStdin = (scriptArgs: readonly string[]) => stdinProgram(true, [first], scriptArgs);
    if (source === undefined) return fromStdin([]);
    if (source === '--') {
      const entry = args[2];
      if (entry !== undefined && entry !== '' && entry !== '-') return { kind: 'printProgram' };
      return fromStdin(args.slice(2));
    }
    if (source === '' || source === '-') return fromStdin(args.slice(1));
    if (source.startsWith('-')) {
      // `-p -e <src>`: the eval option's source, printed.
      if (isEvalOption(source)) {
        const nested = classifyAfterStartupOptions(args.slice(1));
        if (nested.kind !== 'eval') return nested;
        return { ...nested, print: true, execArgv: [first, ...nested.execArgv] };
      }
      return { kind: 'badOption', flag: source };
    }
    const option = optionAfterSource(args, 2);
    if (option !== null) return option;
    return {
      kind: 'eval',
      source,
      print: true,
      execArgv: [first, source],
      scriptArgs: argsAfterOptionalTerminator(args, 2),
    };
  }

  if (first === '-r' || first === '--require' || first === '--import') {
    // TODO(backlog: runtime-js/node-cli-preload-import-flags)
    if (args[1] === undefined) {
      return {
        kind: 'usageError',
        message: `node: ${first} requires an argument\n`,
      };
    }
    return { kind: 'preloadContext' };
  }

  if (first.startsWith('--require=') || first.startsWith('--import=')) {
    // TODO(backlog: runtime-js/node-cli-preload-import-flags)
    if (first.endsWith('=')) {
      return {
        kind: 'usageError',
        message: `node: ${first} requires an argument\n`,
      };
    }
    return { kind: 'preloadContext' };
  }

  // Any other leading-`-` arg is an unknown/unsupported node option — loud
  // `bad option`, never absolutized into a `/workspace/<flag>` module path.
  if (first.startsWith('-')) return { kind: 'badOption', flag: first };

  return { kind: 'entry', arg: first, scriptArgs: args.slice(1) };
}

/** The entry options of a classified or launched eval, by its startup options. */
export function nodeEvalEntryOptions(launch: {
  readonly source: string;
  readonly fromStdin?: true;
  readonly print: boolean;
  readonly execArgv: readonly string[];
}): Omit<RunNodeEvalEntryOptions, 'vfs' | 'cwd' | 'twinSubstitution'> {
  const { inputType } = splitInputType(launch.execArgv);
  return {
    kind: 'eval',
    source: launch.source,
    ...(launch.fromStdin === undefined ? {} : { fromStdin: launch.fromStdin }),
    print: launch.print,
    explicitCommonJs: inputType === 'commonjs',
    esModule: inputType === undefined ? 'detect' : inputType === 'module' ? 'always' : 'never',
  };
}
