/**
 * Node v24.16.0 `inspect` colour tables and `formatError`'s stack-frame marks
 * (`lib/internal/util/inspect.js`). Written against the shared primordials: a guest's replaced
 * intrinsic does not reach it, its replaced `inspect.colors`/`inspect.styles` entries do (read live
 * by `inspect.ts` `stylizeWithColor`, as Node).
 */
import { isNodeBuiltinSpecifier, readBuiltinUncached } from '../builtin-registry.ts';
import { primordials } from '../primordials/node-primordials.ts';

export type Stylize = (text: string, styleType: string) => string;

type Uncurried<R, A extends unknown[]> = (self: string, ...args: A) => R;
const P = primordials as typeof primordials & {
  readonly StringPrototypeIndexOf: Uncurried<number, [search: unknown, from?: number]>;
  readonly StringPrototypeEndsWith: Uncurried<boolean, [search: string]>;
  readonly StringPrototypeSplit: Uncurried<string[], [separator: string]>;
  readonly RegExpPrototypeExec: (re: RegExp, text: string) => RegExpExecArray | null;
};

/** `inspect.colors` and `inspect.styles` as Node builds them: null prototype, aliases as accessors. */
export function colorTables(): {
  colors: Record<string, unknown>;
  styles: Record<string, unknown>;
} {
  const colors: Record<string, unknown> = { __proto__: null } as unknown as Record<string, unknown>;
  const fg = 39;
  const bg = 49;
  const codes: [string, number, number][] = [
    ['reset', 0, 0],
    ['bold', 1, 22],
    ['dim', 2, 22],
    ['italic', 3, 23],
    ['underline', 4, 24],
    ['blink', 5, 25],
    ['inverse', 7, 27],
    ['hidden', 8, 28],
    ['strikethrough', 9, 29],
    ['doubleunderline', 21, 24],
    ['black', 30, fg],
    ['red', 31, fg],
    ['green', 32, fg],
    ['yellow', 33, fg],
    ['blue', 34, fg],
    ['magenta', 35, fg],
    ['cyan', 36, fg],
    ['white', 37, fg],
    ['bgBlack', 40, bg],
    ['bgRed', 41, bg],
    ['bgGreen', 42, bg],
    ['bgYellow', 43, bg],
    ['bgBlue', 44, bg],
    ['bgMagenta', 45, bg],
    ['bgCyan', 46, bg],
    ['bgWhite', 47, bg],
    ['framed', 51, 54],
    ['overlined', 53, 55],
    ['gray', 90, fg],
    ['redBright', 91, fg],
    ['greenBright', 92, fg],
    ['yellowBright', 93, fg],
    ['blueBright', 94, fg],
    ['magentaBright', 95, fg],
    ['cyanBright', 96, fg],
    ['whiteBright', 97, fg],
    ['bgGray', 100, bg],
    ['bgRedBright', 101, bg],
    ['bgGreenBright', 102, bg],
    ['bgYellowBright', 103, bg],
    ['bgBlueBright', 104, bg],
    ['bgMagentaBright', 105, bg],
    ['bgCyanBright', 106, bg],
    ['bgWhiteBright', 107, bg],
  ];
  for (let i = 0; i < codes.length; i++) {
    const entry = codes[i] as [string, number, number];
    colors[entry[0]] = [entry[1], entry[2]];
  }
  const aliases = [
    ['gray', 'grey'],
    ['gray', 'blackBright'],
    ['bgGray', 'bgGrey'],
    ['bgGray', 'bgBlackBright'],
    ['dim', 'faint'],
    ['strikethrough', 'crossedout'],
    ['strikethrough', 'strikeThrough'],
    ['strikethrough', 'crossedOut'],
    ['hidden', 'conceal'],
    ['inverse', 'swapColors'],
    ['inverse', 'swapcolors'],
    ['doubleunderline', 'doubleUnderline'],
  ] as const;
  for (let i = 0; i < aliases.length; i++) {
    const [target, alias] = aliases[i] as (typeof aliases)[number];
    P.ObjectDefineProperty(colors, alias, {
      __proto__: null,
      get(this: Record<string, unknown>) {
        return this[target];
      },
      set(this: Record<string, unknown>, value: unknown) {
        this[target] = value;
      },
      configurable: true,
      enumerable: false,
    } as PropertyDescriptor);
  }
  const styles = {
    __proto__: null,
    special: 'cyan',
    number: 'yellow',
    bigint: 'yellow',
    boolean: 'yellow',
    undefined: 'grey',
    null: 'bold',
    string: 'green',
    symbol: 'green',
    date: 'magenta',
    regexp: 'red',
    module: 'underline',
  } as unknown as Record<string, unknown>;
  return { colors, styles };
}

const coreFrame = /^ {4}at (?:[^/\\(]+ \(|)node:(.+):\d+:\d+\)?$/;

/**
 * Node's `formatError` with `colors`: past the message, a `node:<builtin>` frame grey, every other
 * frame its `node_modules/<pkg>` underlined and its working directory grey. No frame: unchanged.
 */
export function markStackFrames(stack: string, message: unknown, stylize: Stylize): string {
  let pos = ((message && P.StringPrototypeIndexOf(stack, message)) || -1) as number;
  if (pos !== -1) pos += (message as { length: number }).length;
  const start = P.StringPrototypeIndexOf(stack, '\n    at', pos);
  if (start === -1) return stack;
  let out = P.StringPrototypeSlice(stack, 0, start);
  const lines = P.StringPrototypeSplit(P.StringPrototypeSlice(stack, start + 1), '\n');
  const cwd = workingDirectory();
  let fileCwd: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i] as string;
    const core = P.RegExpPrototypeExec(coreFrame, line);
    if (core !== null && builtinId(core[1] as string)) {
      out += `\n${stylize(line, 'undefined')}`;
      continue;
    }
    line = markNodeModules(line, stylize);
    if (cwd !== undefined) {
      let marked = markCwd(line, cwd, stylize);
      // Node computes the `file:` form whenever the plain one is absent; it can match only here.
      if (marked === line && P.StringPrototypeIncludes(line, 'file://')) {
        fileCwd ??= fileHref(cwd);
        marked = markCwd(line, fileCwd, stylize);
      }
      line = marked;
    }
    out += `\n${line}`;
  }
  return out;
}

/** Node's `BuiltinModule.exists`, over rifty's registry: its `internal/*` ids are not there. */
function builtinId(id: string): boolean {
  return !P.StringPrototypeStartsWith(id, 'node:') && isNodeBuiltinSpecifier(id);
}

/** Node's `safeGetCWD`: the active process's live `cwd()`, undefined if it throws or is absent. */
function workingDirectory(): string | undefined {
  try {
    const proc = readBuiltinUncached('process') as { cwd(): string } | null;
    return proc === null ? undefined : proc.cwd();
  } catch {
    return undefined;
  }
}

let fileHref: (path: string) => string = () => {
  throw new P.Error('util.inspect colors: no file-URL conversion installed');
};

/**
 * Node's internal `pathToFileUrlHref`, installed by the realm before guest code: a guest's
 * replaced `url.pathToFileURL` export does not reach the stack-frame marks.
 */
export function setInspectFileHref(convert: (path: string) => string): void {
  fileHref = convert;
}

/**
 * Node's `markNodeModules`. Deviation: a `node_modules/<pkg>` with no separator after it ends the
 * marks here; Node 24.16.0 loops on it (`moduleEnd` -1 restarts the search) until it runs out of heap.
 */
function markNodeModules(line: string, stylize: Stylize): string {
  let marked = '';
  let lastPos = 0;
  let searchFrom = 0;
  for (;;) {
    const at = P.StringPrototypeIndexOf(line, 'node_modules', searchFrom);
    if (at === -1) break;
    const separator = line[at - 1];
    const after = line[at + 12];
    if ((after !== '/' && after !== '\\') || (separator !== '/' && separator !== '\\')) {
      searchFrom = at + 1;
      continue;
    }
    const moduleStart = at + 13;
    let moduleEnd = P.StringPrototypeIndexOf(line, separator, moduleStart);
    if (moduleEnd !== -1 && line[moduleStart] === '@')
      moduleEnd = P.StringPrototypeIndexOf(line, separator, moduleEnd + 1);
    if (moduleEnd === -1) break;
    marked += P.StringPrototypeSlice(line, lastPos, moduleStart);
    marked += stylize(P.StringPrototypeSlice(line, moduleStart, moduleEnd), 'module');
    lastPos = moduleEnd;
    searchFrom = moduleEnd;
  }
  return lastPos === 0 ? line : marked + P.StringPrototypeSlice(line, lastPos);
}

function markCwd(line: string, cwd: string, stylize: Stylize): string {
  let cwdStart = P.StringPrototypeIndexOf(line, cwd);
  if (cwdStart === -1) return line;
  let cwdLength = cwd.length;
  if (P.StringPrototypeSlice(line, cwdStart - 7, cwdStart) === 'file://') {
    cwdLength += 7;
    cwdStart -= 7;
  }
  const start = line[cwdStart - 1] === '(' ? cwdStart - 1 : cwdStart;
  const end = start !== cwdStart && P.StringPrototypeEndsWith(line, ')') ? -1 : line.length;
  const cwdEnd = cwdStart + cwdLength + 1;
  let marked = P.StringPrototypeSlice(line, 0, start);
  marked += stylize(P.StringPrototypeSlice(line, start, cwdEnd), 'undefined');
  marked += P.StringPrototypeSlice(line, cwdEnd, end);
  if (end === -1) marked += stylize(')', 'undefined');
  return marked;
}
