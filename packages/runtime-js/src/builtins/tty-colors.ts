/**
 * Node v24.16.0 `internal/tty.js` `getColorDepth`/`hasColors` (on `tty.WriteStream.prototype`)
 * and `internal/util/colors.js` `shouldColorize`: the one env → colour-depth rule. Primordials,
 * as Node's: a guest's later `RegExp.prototype.exec = …` changes no depth.
 */
import { loadBuiltin, primordials } from '@riftydev/io';
import { invalidArgType, outOfRange } from '../internal/node-received.ts';

const {
  ArrayPrototypeSome,
  NumberIsInteger,
  NumberMAX_SAFE_INTEGER,
  ObjectCreate,
  ObjectDefineProperty,
  ObjectGetOwnPropertyNames,
  ObjectGetPrototypeOf,
  ObjectPrototypeHasOwnProperty: hasOwn,
  RegExpPrototypeExec,
  SafeWeakSet,
  String: StringCtor,
  StringPrototypeSplit,
  StringPrototypeToLowerCase,
} = primordials as unknown as {
  ArrayPrototypeSome<T>(list: readonly T[], test: (item: T) => boolean): boolean;
  NumberIsInteger(value: unknown): boolean;
  NumberMAX_SAFE_INTEGER: number;
  ObjectCreate(proto: object | null): Env;
  ObjectDefineProperty(target: object, key: PropertyKey, descriptor: PropertyDescriptor): object;
  ObjectGetOwnPropertyNames(target: object): string[];
  ObjectGetPrototypeOf(target: object): object | null;
  ObjectPrototypeHasOwnProperty(target: unknown, key: string): boolean;
  RegExpPrototypeExec(re: RegExp, value: unknown): unknown;
  SafeWeakSet: new () => WarnedSet;
  String(value: unknown): string;
  StringPrototypeSplit(value: string, separator: string, limit: number): string[];
  StringPrototypeToLowerCase(value: unknown): string;
};

type Env = Record<string, unknown>;
interface WarnedSet {
  has(value: object): boolean;
  add(value: object): unknown;
}
interface ColorProcess {
  readonly env: Env;
  readonly platform: string;
  emitWarning(message: string, type: string): void;
}

const COLORS_2 = 1;
const COLORS_16 = 4;
const COLORS_256 = 8;
const COLORS_16m = 24;

// A plain object, as Node's: `TERM=constructor` reads `Object.prototype`'s member.
const TERM_ENVS: Record<string, number> = {
  eterm: COLORS_16,
  cons25: COLORS_16,
  console: COLORS_16,
  cygwin: COLORS_16,
  dtterm: COLORS_16,
  gnome: COLORS_16,
  hurd: COLORS_16,
  jfbterm: COLORS_16,
  konsole: COLORS_16,
  kterm: COLORS_16,
  mlterm: COLORS_16,
  mosh: COLORS_16m,
  putty: COLORS_16,
  st: COLORS_16,
  'rxvt-unicode-24bit': COLORS_16m,
  terminator: COLORS_16m,
  'xterm-kitty': COLORS_16m,
};

const CI_ENVS: readonly string[] = [
  'APPVEYOR',
  'BUILDKITE',
  'CIRCLECI',
  'DRONE',
  'GITEA_ACTIONS',
  'GITHUB_ACTIONS',
  'GITLAB_CI',
  'TRAVIS',
];
const CI_COLORS: readonly number[] = [
  COLORS_256,
  COLORS_256,
  COLORS_16m,
  COLORS_256,
  COLORS_16m,
  COLORS_16m,
  COLORS_256,
  COLORS_256,
];

const TERM_ENVS_REG_EXP = [
  /ansi/,
  /color/,
  /linux/,
  /direct/,
  /^con[0-9]*x[0-9]/,
  /^rxvt/,
  /^screen/,
  /^xterm/,
  /^vt100/,
  /^vt220/,
];

const matches = (re: RegExp, value: unknown): boolean => RegExpPrototypeExec(re, value) !== null;

// Bound by `process-public.ts`: importing it here would close a cycle through `process.ts`.
let readProcess: (() => object) | null = null;
export function bindColorProcess(read: () => object): void {
  readProcess = read;
}

/** Node's `process`: the realm's `node:process`. */
function colorProcess(): ColorProcess {
  if (!readProcess) throw new Error('tty colours read before node:process was bound');
  return readProcess() as ColorProcess;
}

/**
 * Node's module-level `warned`, per process: a realm may run several, and several bundle copies
 * (one realm record, as `clone-marks.ts`); never on `process`, which a guest sees and may freeze.
 */
const WARNED = Symbol.for('rifty.runtime-js.tty-colors-warned.v1');
const realm = globalThis as { [WARNED]?: WarnedSet };

function warnedProcesses(): WarnedSet {
  const existing = realm[WARNED];
  if (existing !== undefined) return existing;
  const created = new SafeWeakSet();
  ObjectDefineProperty(realm, WARNED, {
    __proto__: null,
    value: created,
  } as PropertyDescriptor);
  return created;
}

/**
 * Node's `process.env` stores every assigned value as its string; rifty's keeps the value
 * (`backlog/runtime-js/process-env-node-prototype`). So the process's own env object reads as
 * Node's would hold it (`= 1` → `'1'`, `= undefined` → `'undefined'`); any other `env` raw, as Node
 * reads it.
 */
function asNodeEnv(env: Env): Env {
  if (env !== colorProcess().env) return env;
  const strings = ObjectCreate(ObjectGetPrototypeOf(env));
  const keys = ObjectGetOwnPropertyNames(env);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i] as string;
    const value = StringCtor(env[key]);
    ObjectDefineProperty(strings, key, {
      __proto__: null,
      value,
      enumerable: true,
    } as PropertyDescriptor);
  }
  return strings;
}

function warnOnDeactivatedColors(env: Env): void {
  const proc = colorProcess();
  const warned = warnedProcesses();
  if (warned.has(proc)) return;
  let name = '';
  // Node's two reads per key (an accessor env sees both).
  if (env.NODE_DISABLE_COLORS !== undefined && env.NODE_DISABLE_COLORS !== '') {
    name = 'NODE_DISABLE_COLORS';
  }
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') {
    if (name !== '') name += "' and '";
    name += 'NO_COLOR';
  }
  if (name !== '') {
    proc.emitWarning(
      `The '${name}' env is ignored due to the 'FORCE_COLOR' env being set.`,
      'Warning',
    );
    warned.add(proc);
  }
}

export function getColorDepth(given: Env = colorProcess().env): number {
  const env = asNodeEnv(given);
  if (env.FORCE_COLOR !== undefined) {
    switch (env.FORCE_COLOR) {
      case '':
      case '1':
      case 'true':
        warnOnDeactivatedColors(env);
        return COLORS_16;
      case '2':
        warnOnDeactivatedColors(env);
        return COLORS_256;
      case '3':
        warnOnDeactivatedColors(env);
        return COLORS_16m;
      default:
        return COLORS_2;
    }
  }
  if (
    (env.NODE_DISABLE_COLORS !== undefined && env.NODE_DISABLE_COLORS !== '') ||
    (env.NO_COLOR !== undefined && env.NO_COLOR !== '') ||
    env.TERM === 'dumb'
  ) {
    return COLORS_2;
  }
  if (colorProcess().platform === 'win32') {
    // Node's lazy `require('os').release()`.
    const release = (loadBuiltin('os') as { release(): string }).release();
    const os = StringPrototypeSplit(release, '.', 3);
    if (+(os[0] as string) >= 10) {
      const build = +(os[2] as string);
      if (build >= 14931) return COLORS_16m;
      if (build >= 10586) return COLORS_256;
    }
    return COLORS_16;
  }
  if (env.TMUX) return COLORS_16m;
  if (hasOwn(env, 'TF_BUILD') && hasOwn(env, 'AGENT_NAME')) return COLORS_16;
  if (hasOwn(env, 'CI')) {
    for (let i = 0; i < CI_ENVS.length; i++) {
      if (hasOwn(env, CI_ENVS[i] as string)) return CI_COLORS[i] as number;
    }
    if (env.CI_NAME === 'codeship') return COLORS_256;
    return COLORS_2;
  }
  if ('TEAMCITY_VERSION' in env) {
    return matches(/^(9\.(0*[1-9]\d*)\.|\d{2,}\.)/, env.TEAMCITY_VERSION) ? COLORS_16 : COLORS_2;
  }
  switch (env.TERM_PROGRAM) {
    case 'iTerm.app':
      if (!env.TERM_PROGRAM_VERSION || matches(/^[0-2]\./, env.TERM_PROGRAM_VERSION)) {
        return COLORS_256;
      }
      return COLORS_16m;
    case 'HyperTerm':
    case 'MacTerm':
      return COLORS_16m;
    case 'Apple_Terminal':
      return COLORS_256;
  }
  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit') return COLORS_16m;
  if (env.TERM) {
    if (matches(/truecolor/, env.TERM)) return COLORS_16m;
    if (matches(/^xterm-256/, env.TERM)) return COLORS_256;
    const termEnv = StringPrototypeToLowerCase(env.TERM);
    if (TERM_ENVS[termEnv]) return TERM_ENVS[termEnv];
    if (ArrayPrototypeSome(TERM_ENVS_REG_EXP, (term) => matches(term, termEnv))) return COLORS_16;
  }
  if (env.COLORTERM) return COLORS_16;
  return COLORS_2;
}

export function hasColors(count?: unknown, env?: Env): boolean {
  let colors = count;
  let from = env;
  if (
    from === undefined &&
    (colors === undefined || (typeof colors === 'object' && colors !== null))
  ) {
    from = colors as Env | undefined;
    colors = 16;
  } else if (typeof colors !== 'number') {
    // Node's `validateInteger(count, 'count', 2)`.
    throw invalidArgType('"count" argument', 'of type number', colors);
  } else if (!NumberIsInteger(colors)) {
    throw outOfRange('count', 'an integer', colors);
  } else if (colors < 2 || colors > NumberMAX_SAFE_INTEGER) {
    throw outOfRange('count', `>= 2 && <= ${NumberMAX_SAFE_INTEGER}`, colors);
  }
  return (colors as number) <= 2 ** getColorDepth(from);
}

/** Node's `shouldColorize(stream)`: `FORCE_COLOR` first, else a TTY whose depth is > 2. */
export function shouldColorize(stream: unknown): boolean {
  if (asNodeEnv(colorProcess().env).FORCE_COLOR !== undefined) return getColorDepth() > 2;
  const target = stream as { isTTY?: unknown; getColorDepth?: () => unknown } | null | undefined;
  if (!target?.isTTY) return false;
  return typeof target.getColorDepth === 'function' ? (target.getColorDepth() as number) > 2 : true;
}
