import type { Vfs } from '@riftydev/vfs';

/** nopt's Boolean reading of a config string, which `.npmrc`, `npm_config_*` and `--x=y` share. */
function npmBoolean(value: string): boolean {
  if (value === 'null' || value === 'false') return false;
  return Number.isNaN(Number(value)) || Number(value) !== 0;
}

interface NpmConfigSource {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
}

/**
 * One npm setting as its text: `npm_config_*`, then the project's `.npmrc`. `~/.npmrc` is not read
 * (docs/public/compat/package-tooling.md).
 */
export async function npmConfigValue(
  vfs: Vfs,
  { cwd, env = {} }: NpmConfigSource,
  key: 'ignore-scripts' | 'loglevel',
): Promise<{ readonly value: string; readonly from: string } | undefined> {
  const inherited = npmEnvValue(env, key);
  if (inherited !== undefined) return { value: inherited, from: 'the environment' };
  const path = `${cwd}/.npmrc`;
  if (!(await vfs.exists(path))) return undefined;
  const value = npmrcValue(await vfs.readFileText(path), key, env);
  return value === undefined ? undefined : { value, from: '.npmrc' };
}

/** `npm_config_<key>` in any case, the last one wins; an empty one is not set. */
export function npmEnvValue(
  env: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  const name = `npm_config_${key}`.replaceAll('-', '_');
  return Object.entries(env ?? {}).findLast(
    ([variable, value]) => variable.toLowerCase().replaceAll('-', '_') === name && value !== '',
  )?.[1];
}

/** npm's `ignore-scripts`: the command line, then {@link npmConfigValue}. */
export async function npmIgnoreScripts(
  vfs: Vfs,
  source: NpmConfigSource,
  flag?: boolean,
): Promise<boolean> {
  if (flag !== undefined) return flag;
  const set = await npmConfigValue(vfs, source, 'ignore-scripts');
  return set !== undefined && (set.value === '' || npmBoolean(set.value));
}

/** One top-level key of an ini file, last one wins; a bare key is an empty value. */
function npmrcValue(
  text: string,
  key: string,
  env: Readonly<Record<string, string>>,
): string | undefined {
  let result: string | undefined;
  for (const raw of text.split(/[\r\n]+/u)) {
    const line = raw.trim();
    if (line.startsWith('[')) break;
    const [name = '', ...rest] = line.split('=');
    if (iniText(name) !== key) continue;
    result = iniText(rest.join('=')).replace(
      /\$\{([^}]+)\}/gu,
      (reference, variable: string) => env[variable] ?? reference,
    );
  }
  return result;
}

/** Without its quotes, or without the comment an unquoted text ends in. */
function iniText(text: string): string {
  const quoted = /^(["'])(.*)\1$/u.exec(text.trim());
  return quoted ? quoted[2]! : text.replace(/[;#].*$/u, '').trim();
}

/** npm reads its flags anywhere before `--`; nopt takes a following `true`/`false` as the value. */
export function takeIgnoreScripts(args: readonly string[]): {
  readonly ignoreScripts?: boolean;
  readonly rest: readonly string[];
} {
  let ignoreScripts: boolean | undefined;
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') return { ignoreScripts, rest: [...rest, ...args.slice(index)] };
    const flag = /^--(no-)?ignore-scripts(?:=(.*))?$/.exec(arg);
    if (!flag) {
      rest.push(arg);
      continue;
    }
    let value = flag[2];
    const next = args[index + 1];
    if (value === undefined && (next === 'true' || next === 'false')) {
      value = next;
      index += 1;
    }
    ignoreScripts = (value === undefined || npmBoolean(value)) !== (flag[1] !== undefined);
  }
  return { ignoreScripts, rest };
}
