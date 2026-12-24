import type { Vfs } from '@riftydev/vfs';

/** nopt's Boolean reading of a config string, which `.npmrc` and `npm_config_*` share. */
function npmBoolean(text: string): boolean {
  const value = text.trim();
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
  key: 'ignore-scripts' | 'loglevel' | 'registry',
): Promise<{ readonly value: string; readonly from: string } | undefined> {
  const inherited = npmEnvValue(env, key);
  if (inherited !== undefined)
    return { value: npmField(inherited, key, env), from: 'the environment' };
  const path = `${cwd}/.npmrc`;
  if (!(await vfs.exists(path))) return undefined;
  const value = npmrcValue(await vfs.readFileText(path), key, env);
  return value === undefined ? undefined : { value, from: '.npmrc' };
}

/** `npm_config_<key>` in any case, the last of them; an empty one is not set. */
export function npmEnvValue(
  env: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined {
  const name = `npm_config_${key}`.replaceAll('-', '_');
  return Object.entries(env ?? {})
    .filter(([it, value]) => it.toLowerCase().replaceAll('-', '_') === name && value !== '')
    .pop()?.[1];
}

/** npm's `ignore-scripts`: the command line, then {@link npmConfigValue}. */
export async function npmIgnoreScripts(
  vfs: Vfs,
  source: NpmConfigSource,
  flag?: boolean,
): Promise<boolean> {
  if (flag !== undefined) return flag;
  const set = await npmConfigValue(vfs, source, 'ignore-scripts');
  return set !== undefined && npmBoolean(set.value);
}

/** Of npm's settings, those rifty reads, as npm hands them to its scripts (`set-envs.js`): one that
 * is not the default, or puts the default back over a lower source. */
export async function npmSettingsEnv(
  vfs: Vfs,
  at: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
  ignoreScriptsFlag: boolean | undefined,
): Promise<Record<string, string>> {
  const registry = await npmRegistry(vfs, at);
  const below = await npmIgnoreScripts(vfs, at);
  const ignore = ignoreScriptsFlag ?? below;
  const fromCaller =
    ignoreScriptsFlag === undefined && npmEnvValue(at.env, 'ignore-scripts') !== undefined;
  return {
    ...(registry === undefined ? {} : { npm_config_registry: registry }),
    ...(ignore && !fromCaller ? { npm_config_ignore_scripts: 'true' } : {}),
    ...(!ignore && below ? { npm_config_ignore_scripts: '' } : {}),
  };
}

const NPM_REGISTRY = 'https://registry.npmjs.org/';

/** The registry npm tells its scripts of, the project's or the connected one: not its default, and
 * nothing over the caller's own variable. */
export async function npmRegistry(
  vfs: Vfs,
  at: { readonly cwd: string; readonly env: Readonly<Record<string, string>> },
): Promise<string | undefined> {
  if (npmEnvValue(at.env, 'registry') !== undefined) return undefined;
  // On demand: a sandbox may be composed without net.
  const { connectedRegistry } = await import('./connected-registry.ts');
  const value = (await npmConfigValue(vfs, at, 'registry'))?.value || connectedRegistry();
  const url = value && URL.canParse(value) ? new URL(value).href : value;
  return url === NPM_REGISTRY ? undefined : url;
}

/** One top-level key of an ini file, last one wins; a bare key is an empty value. */
function npmrcValue(
  text: string,
  key: string,
  env: Readonly<Record<string, string>>,
): string | undefined {
  let result: string | undefined;
  for (const line of text.split(/[\r\n]+/u)) {
    if (/^\[[^\]]*\]\s*$/u.test(line)) break;
    const [left = '', ...rest] = line.split('=');
    const name = expand(iniText(left), env);
    // `key[]=` makes a list, and any list is true.
    if (key === 'ignore-scripts' && name === `${key}[]`) return 'true';
    if (name === key) result = npmField(iniText(rest.join('=')), key, env);
  }
  return result;
}

/** @npmcli/config's `parse-field.js`: a boolean is read before its variables are. */
function npmField(raw: string, key: string, env: Readonly<Record<string, string>>): string {
  const text = raw.trim();
  if (key === 'ignore-scripts' && text === '') return 'true';
  if (key === 'ignore-scripts' && text === 'undefined') return 'false';
  return expand(text, env);
}

/** `${NAME}` and `${NAME?}` of @npmcli/config's `env-replace.js`: a missing name stays, or is empty. */
function expand(text: string, env: Readonly<Record<string, string>>): string {
  return text.replace(
    /(?<!\\)(\\*)\$\{([^${}?]+)(\?)?\}/gu,
    (reference, escapes: string, name: string, optional?: string) =>
      escapes.length % 2 === 1
        ? reference.slice((escapes.length + 1) / 2)
        : escapes.slice(escapes.length / 2) + (env[name] ?? (optional ? '' : `\${${name}}`)),
  );
}

/** `ini`'s reading of a key or value: JSON in quotes, else up to an unescaped `;` or `#`. */
function iniText(text: string): string {
  const quoted = /^(["'])(.*)\1$/u.exec(text.trim());
  if (!quoted) {
    const [plain] = /^(?:\\.|[^;#\\]|\\$)*/u.exec(text.trim())!;
    return plain.replace(/\\([\\;#])/gu, '$1').trim();
  }
  const json = quoted[1] === '"' ? quoted[0] : quoted[2]!;
  try {
    return String(JSON.parse(json));
  } catch {
    return json;
  }
}

/** npm reads its flags anywhere before `--`; nopt takes `true`/`false`, after `=` or next, as the
 * value, and any other text after `=` as the next word. */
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
    if (value && value !== 'true' && value !== 'false') rest.push(value);
    ignoreScripts = (value !== 'false') !== (flag[1] !== undefined);
  }
  return { ignoreScripts, rest };
}

/** npm takes the value of `--cpu` after `=` or as the next word. */
export function joinFlagValues(args: readonly string[]): string[] {
  return args.flatMap((word, index) => {
    if (args[index - 1] === '--cpu') return [];
    return word === '--cpu' ? [`--cpu=${args[index + 1] ?? ''}`] : [word];
  });
}
