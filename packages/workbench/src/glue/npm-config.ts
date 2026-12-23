import type { Vfs } from '@riftydev/vfs';

type Env = Readonly<Record<string, string>>;

/** nopt's Boolean reading of a config string. */
function npmBoolean(value: string): boolean {
  if (value === 'null' || value === 'false') return false;
  return Number.isNaN(Number(value)) || Number(value) !== 0;
}

/** @npmcli/config's reading of `.npmrc` and `npm_config_*`: only an empty text as written is true. */
function configBoolean(text: string, env: Env): boolean {
  const value = text.trim();
  if (value === '') return true;
  return npmBoolean(
    value.replace(
      /\$\{([^${}?]+)(\?)?\}/gu,
      (reference, name: string, optional?: string) => env[name] ?? (optional ? '' : reference),
    ),
  );
}

/**
 * npm's `ignore-scripts`: command line, then `npm_config_ignore_scripts`, then the project's
 * `.npmrc`. The only `.npmrc` key the built-in npm reads; `~/.npmrc` is not read
 * (docs/public/compat/package-tooling.md).
 */
export async function npmIgnoreScripts(
  vfs: Vfs,
  { cwd, env = {} }: { readonly cwd: string; readonly env?: Env },
  flag?: boolean,
): Promise<boolean> {
  if (flag !== undefined) return flag;
  for (const [name, value] of Object.entries(env)) {
    if (/^npm_config_ignore[_-]scripts$/i.test(name) && value !== '')
      return configBoolean(value, env);
  }
  const path = `${cwd}/.npmrc`;
  if (!(await vfs.exists(path))) return false;
  return npmrcBoolean(await vfs.readFileText(path), 'ignore-scripts', env);
}

/** One top-level key of an ini file, last one wins. */
function npmrcBoolean(text: string, key: string, env: Env): boolean {
  let result = false;
  for (const raw of text.split(/[\r\n]+/u)) {
    const line = raw.trim();
    if (line.startsWith('[')) break;
    const [name = '', ...rest] = line.split('=');
    if (iniText(name) !== key) continue;
    result = configBoolean(iniText(rest.join('=')), env);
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
    ignoreScripts = (!value || npmBoolean(value)) !== (flag[1] !== undefined);
  }
  return { ignoreScripts, rest };
}
