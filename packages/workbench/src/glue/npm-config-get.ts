/**
 * `npm config get <key>…` as npm 11.21.3 prints it, for the keys tools ask. Any other key, flag
 * or `npm config` command refuses by name: docs/public/compat/package-tooling.md.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { NPM_PUBLIC_REGISTRY } from './registry-fetch.ts';

/** npm's defaults, as `npm config get` prints them. */
const DEFAULTS: Readonly<Record<string, string>> = {
  'https-proxy': 'null',
  'ignore-scripts': 'false',
  'min-release-age': 'null',
  preid: '',
  registry: `${NPM_PUBLIC_REGISTRY}/`,
  'save-exact': 'false',
  'tag-version-prefix': 'v',
};
const BOOLEANS: ReadonlySet<string> = new Set(['ignore-scripts', 'save-exact']);

type Env = Readonly<Record<string, string>>;

export interface NpmConfigGetRequest {
  readonly keys: readonly string[];
  /** `--no-workspaces`: npm then takes the nearest package for the project, a workspace included. */
  readonly noWorkspaces: boolean;
}

/** `null`: not a config command. `npm get` is npm's own short form. */
export function parseNpmConfigGet(args: readonly string[]): NpmConfigGetRequest | null {
  const [command, ...rest] = args;
  if (command !== 'config' && command !== 'c' && command !== 'get') return null;
  const sub = command === 'get' ? 'get' : rest.shift();
  if (sub !== 'get') throw new NotImplementedError(`npm.config.${sub ?? 'help'}`);
  let noWorkspaces = false;
  const keys: string[] = [];
  for (const arg of rest) {
    if (arg === '--no-workspaces' || arg === '--workspaces=false') noWorkspaces = true;
    else if (arg.startsWith('-') && arg !== '--include-workspace-root')
      throw new NotImplementedError('npm.config.get.flag', arg);
    else if (!arg.startsWith('-')) keys.push(arg);
  }
  if (keys.length === 0) throw new NotImplementedError('npm.config.list');
  return { keys, noWorkspaces };
}

/** `npmrcs`: the user's file, then the project's. */
export function npmConfigGet(keys: readonly string[], env: Env, npmrcs: readonly string[]): string {
  const values = Object.assign({}, ...npmrcs.map(readNpmrc), readEnv(env)) as Env;
  return keys
    .map((key) => {
      const value = configValue(key, values, env);
      return keys.length > 1 ? `${key}=${value}` : value;
    })
    .join('\n');
}

function configValue(key: string, values: Env, env: Env): string {
  const scoped = /^@[^:]+:registry$/u.test(key);
  if (!scoped && !Object.hasOwn(DEFAULTS, key))
    throw new NotImplementedError('npm.config.get.key', key);
  if (!Object.hasOwn(values, key)) return scoped ? 'undefined' : DEFAULTS[key]!;
  const raw = values[key]!.trim();
  if (raw === '' && BOOLEANS.has(key)) return 'true';
  const value = replaceEnv(raw, env);
  // npm prints no value that carries a secret.
  if (/:\/\/[^/@]*:[^/@]*@|\bnpms?_[a-z0-9]{36}/iu.test(value))
    throw new Error(`The ${key} option is protected, and cannot be retrieved in this way`);
  return key === 'min-release-age' && !Number.isNaN(Number(value)) ? `${Number(value)}` : value;
}

/** `${NAME}` from the env; an unset one stays as written, `${NAME?}` is then empty. */
function replaceEnv(value: string, env: Env): string {
  return value.replace(
    /(?<!\\)(\\*)\$\{([^${}?]+)(\?)?\}/gu,
    (whole, escapes: string, name: string, optional?: string) =>
      escapes.length % 2 === 1
        ? whole.slice((escapes.length + 1) / 2)
        : escapes.slice(escapes.length / 2) + (env[name] ?? (optional ? '' : `\${${name}}`)),
  );
}

function readEnv(env: Env): Env {
  return Object.fromEntries(
    Object.entries(env)
      .filter(([name, value]) => /^npm_config_/iu.test(name) && value !== '')
      .map(([name, value]) => [
        name
          .slice('npm_config_'.length)
          .replace(/(?!^)_/gu, '-')
          .toLowerCase(),
        value,
      ]),
  );
}

/** The top-level keys of an ini file, the last one of a name wins; a bare key is `true`. */
function readNpmrc(text: string): Env {
  const values: Record<string, string> = {};
  for (const line of text.split(/[\r\n]+/u)) {
    if (/^\s*(?:[;#]|$)/u.test(line)) continue;
    if (/^\[[^\]]*\]\s*$/u.test(line)) break;
    const [, name, assigned] = /^([^=]+)(=.*)?$/u.exec(line) ?? [];
    if (name !== undefined)
      values[iniText(name)] = assigned === undefined ? 'true' : iniText(assigned.slice(1));
  }
  return values;
}

/** A quoted text is JSON; any other ends at an unescaped `;` or `#`. */
function iniText(raw: string): string {
  const text = raw.trim();
  const quoted = /^(["'])(.*)\1$/u.exec(text);
  if (!quoted)
    return text.replace(/\\([\\;#])|[;#].*$/gu, (_, escaped?: string) => escaped ?? '').trim();
  const inner = quoted[1] === "'" ? quoted[2]! : text;
  try {
    return String(JSON.parse(inner));
  } catch {
    return inner;
  }
}
