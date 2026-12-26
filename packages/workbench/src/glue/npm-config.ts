import type { NpmTreeOptions } from '@riftydev/npm-client';
import { RIFTY_ACCOUNT } from '@riftydev/runtime-js/internal';
import type { CommandContext } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import { normalizePath } from '@riftydev/vfs/internal';

/** nopt's Boolean reading of a config string, which `.npmrc` and `npm_config_*` share. */
export function npmBoolean(text: string): boolean {
  const value = text.trim();
  if (value === 'null' || value === 'false') return false;
  return Number.isNaN(Number(value)) || Number(value) !== 0;
}

/** The settings that are true or false, of those rifty reads. */
const BOOLEANS = ['ignore-scripts', 'legacy-peer-deps', 'strict-peer-deps', 'force'] as const;
type NpmBoolean = (typeof BOOLEANS)[number];
export type NpmFlags = Readonly<Partial<Record<NpmBoolean, boolean>>>;
export const isBoolean = (key: string) => (BOOLEANS as readonly string[]).includes(key);

export interface NpmConfigSource {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  /** The user's `.npmrc` in `vfs`, where that is not its guest path; null: out of reach. */
  readonly userconfig?: string | null;
}
export type NpmContext = CommandContext & Pick<NpmConfigSource, 'userconfig'>;

interface NpmConfigEntry {
  readonly value: string;
  readonly from: string;
}

/** Every setting as its text: the user's `.npmrc`, over it the project's, over both `npm_config_*`. */
export async function readNpmConfig(
  vfs: Vfs,
  source: NpmConfigSource,
): Promise<Map<string, NpmConfigEntry>> {
  const { cwd, env = {}, userconfig = await npmUserConfig(vfs, source) } = source;
  const config = new Map<string, NpmConfigEntry>();
  for (const { from, entries } of await npmrcFiles(vfs, { cwd, env, userconfig }))
    for (const [key, value] of entries) config.set(key, { value, from });
  for (const [name, value] of Object.entries(env)) {
    const key = npmEnvKey(name);
    // An empty one is not set.
    if (key && value !== '')
      config.set(key, { value: npmField(value, key, env), from: 'the environment' });
  }
  return config;
}

/** Each `.npmrc` by itself, the user's first. */
export async function npmrcFiles(
  vfs: Vfs,
  source: NpmConfigSource,
): Promise<{ readonly from: string; readonly entries: ReadonlyMap<string, string> }[]> {
  const { cwd, env = {}, userconfig = await npmUserConfig(vfs, source) } = source;
  const files = [];
  for (const [path, from] of [
    [userconfig, '~/.npmrc'],
    [`${cwd}/.npmrc`, '.npmrc'],
  ] as const)
    if (path !== null && (await vfs.exists(path)))
      files.push({ from, entries: npmrcEntries(await vfs.readFileText(path), env) });
  return files;
}

/** The user's `.npmrc` as a program names it: the project's may say where. `from`: npm's own cwd. */
export async function npmUserConfig(
  vfs: Vfs,
  { cwd, env = {} }: NpmConfigSource,
  from = cwd,
): Promise<string> {
  const set = (await readNpmConfig(vfs, { cwd, env, userconfig: null })).get('userconfig')?.value;
  const path = (set || '~/.npmrc').replace(/^~(?=\/)/, env.HOME ?? RIFTY_ACCOUNT.homedir);
  return normalizePath(path.startsWith('/') ? path : `${from}/${path}`);
}

/** The key of an `npm_config_*` variable; the ones that start with `//` are taken as written. */
function npmEnvKey(name: string): string | undefined {
  const key = /^npm_config_(.+)$/i.exec(name)?.[1];
  return key?.startsWith('//') ? key : key?.replace(/(?!^)_/g, '-').toLowerCase();
}

/** `npm_config_<key>` in any case, the last of them; an empty one is not set. */
export const npmEnvValue = (
  env: Readonly<Record<string, string>> | undefined,
  key: string,
): string | undefined =>
  Object.entries(env ?? {})
    .filter(([name, value]) => npmEnvKey(name) === key && value !== '')
    .pop()?.[1];

export const npmIgnoreScripts = (vfs: Vfs, source: NpmConfigSource, flag?: boolean) =>
  npmSetting(vfs, source, 'ignore-scripts', flag);

/** A boolean setting: the command line, then {@link readNpmConfig}. */
async function npmSetting(
  vfs: Vfs,
  source: NpmConfigSource,
  key: NpmBoolean,
  flag?: boolean,
): Promise<boolean> {
  if (flag !== undefined) return flag;
  const set = (await readNpmConfig(vfs, source)).get(key);
  return set !== undefined && npmBoolean(set.value);
}

/** How the project wants its peers placed; undefined: as npm does by itself. */
export async function npmTreeOptions(
  vfs: Vfs,
  source: NpmConfigSource,
  flags: NpmFlags,
): Promise<NpmTreeOptions | undefined> {
  const is = (key: NpmBoolean) => npmSetting(vfs, source, key, flags[key]);
  const options = {
    legacyPeerDeps: await is('legacy-peer-deps'),
    strictPeerDeps: await is('strict-peer-deps'),
    force: await is('force'),
  };
  return Object.values(options).includes(true) ? options : undefined;
}

/** Of npm's settings, those rifty reads, as npm hands them to its scripts (`set-envs.js`): one that
 * is not the default, or puts the default back over a lower source. */
export async function npmSettingsEnv(
  vfs: Vfs,
  at: NpmConfigSource,
  flags: NpmFlags,
  registryFlag?: string,
): Promise<Record<string, string>> {
  const registry = registryFlag ?? (await npmRegistry(vfs, at));
  const settings: Record<string, string> =
    registry === undefined ? {} : { npm_config_registry: registry };
  for (const key of BOOLEANS) {
    const below = await npmSetting(vfs, at, key);
    const value = flags[key] ?? below;
    const fromCaller = flags[key] === undefined && npmEnvValue(at.env, key) !== undefined;
    const name = `npm_config_${key.replaceAll('-', '_')}`;
    if (value && !fromCaller) settings[name] = 'true';
    if (!value && below) settings[name] = '';
  }
  return settings;
}

export const NPM_REGISTRY = 'https://registry.npmjs.org/';

/** The registry npm tells its scripts of, the project's or the connected one: not its default, and
 * nothing over the caller's own variable. */
export async function npmRegistry(vfs: Vfs, at: NpmConfigSource): Promise<string | undefined> {
  if (npmEnvValue(at.env, 'registry') !== undefined) return undefined;
  // On demand: a sandbox may be composed without net.
  const { connectedRegistry } = await import('./connected-registry.ts');
  const value = (await readNpmConfig(vfs, at)).get('registry')?.value ?? connectedRegistry();
  const url = value && URL.canParse(value) ? new URL(value).href : value;
  return url === NPM_REGISTRY ? undefined : url;
}

/** The top-level keys of an ini file; a bare key is an empty value. */
function npmrcEntries(text: string, env: Readonly<Record<string, string>>): Map<string, string> {
  const entries = new Map<string, string>();
  const lists = new Set<string>();
  for (const line of text.split(/[\r\n]+/u)) {
    if (/^\[[^\]]*\]\s*$/u.test(line)) break;
    const [left = '', ...rest] = line.split('=');
    const name = expand(iniText(left), env);
    // `key[]=` makes a list, and any list is true.
    const list = name.endsWith('[]') ? name.slice(0, -2) : undefined;
    if (list !== undefined && isBoolean(list)) {
      entries.set(list, 'true');
      lists.add(list);
    } else if (!lists.has(name)) entries.set(name, npmField(iniText(rest.join('=')), name, env));
  }
  return entries;
}

/** @npmcli/config's `parse-field.js`: a boolean is read before its variables are. */
function npmField(raw: string, key: string, env: Readonly<Record<string, string>>): string {
  const text = raw.trim();
  if (isBoolean(key) && text === '') return 'true';
  if (isBoolean(key) && text === 'undefined') return 'false';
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

export function takeIgnoreScripts(args: readonly string[]) {
  const { flags, rest } = takeNpmFlags(args, ['ignore-scripts']);
  return { ignoreScripts: flags['ignore-scripts'], rest };
}

/** npm reads its flags anywhere before `--`; nopt takes `true`/`false`, after `=` or next, as the
 * value, and any other text after `=` as the next word. */
export function takeNpmFlags(
  args: readonly string[],
  keys: readonly NpmBoolean[] = BOOLEANS,
): { readonly flags: NpmFlags; readonly rest: readonly string[] } {
  const flags: Partial<Record<NpmBoolean, boolean>> = {};
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') return { flags, rest: [...rest, ...args.slice(index)] };
    const flag = /^--(no-)?([a-z-]+)(?:=(.*))?$/.exec(arg === '-f' ? '--force' : arg);
    const key = keys.find((name) => name === flag?.[2]);
    if (!flag || !key) {
      rest.push(arg);
      continue;
    }
    let value = flag[3];
    const next = args[index + 1];
    if (value === undefined && (next === 'true' || next === 'false')) {
      value = next;
      index += 1;
    }
    if (value && value !== 'true' && value !== 'false') rest.push(value);
    flags[key] = (value !== 'false') !== (flag[1] !== undefined);
  }
  return { flags, rest };
}

/** `--registry <url>` and the like; npm takes a key that is not its own only with `=`. */
export function takeRegistryFlags(args: readonly string[]): {
  readonly registry: Readonly<Record<string, string>>;
  readonly rest: readonly string[];
} {
  const registry: Record<string, string> = {};
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') return { registry, rest: [...rest, ...args.slice(index)] };
    const [, key, value = args[index + 1]] =
      /^--(reg(?:istry)?|replace-registry-host|(?:@[^=]+:registry|\/\/[^=]+)(?==))(?:=(.*))?$/s.exec(
        arg,
      ) ?? [];
    if (key === undefined || !value || value.startsWith('-')) rest.push(arg);
    else {
      registry[key === 'reg' ? 'registry' : key] = value;
      if (!arg.includes('=')) index += 1;
    }
  }
  return { registry, rest };
}

/** Of the command line, what may be printed: no value of a key, no `user:pass@`. */
export const withoutKey = (text: string): string =>
  text
    .replace(/((?:--|npm_config_)(?:[^\s=]*:)?_\w+(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi, '$1***')
    .replace(/:\/\/[^/\s@]*@/g, '://***@');

/** npm takes the value of `--cpu` after `=` or as the next word. */
export function joinFlagValues(args: readonly string[]): string[] {
  return args.flatMap((word, index) => {
    if (args[index - 1] === '--cpu') return [];
    return word === '--cpu' ? [`--cpu=${args[index + 1] ?? ''}`] : [word];
  });
}
