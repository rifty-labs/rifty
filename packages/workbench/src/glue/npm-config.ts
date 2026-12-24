import type { Vfs } from '@riftydev/vfs';

/**
 * One npm setting as its text: `npm_config_*`, then the project's `.npmrc`. `~/.npmrc` is not read
 * (docs/public/compat/package-tooling.md).
 */
export async function npmConfigValue(
  vfs: Vfs,
  { cwd, env = {} }: { readonly cwd: string; readonly env?: Readonly<Record<string, string>> },
  key: string,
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
  return Object.entries(env ?? {})
    .filter(
      ([variable, value]) => variable.toLowerCase().replaceAll('-', '_') === name && value !== '',
    )
    .at(-1)?.[1];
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
