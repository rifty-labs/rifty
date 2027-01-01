import type { NpmTreeOptions } from '@riftydev/npm-client';
import type { CommandContext } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import type { NpmConfig, NpmConfigModules } from './npm-config/generated/npm-config.js';

export const NPM_REGISTRY = 'https://registry.npmjs.org/';

/** One `npm …`; its paths are a program's. */
export interface NpmConfigSource {
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  /** npm's words, as they were given. */
  readonly args?: readonly string[];
  /** Where a file is in `vfs`; null: out of reach. */
  readonly toOwner?: (path: string) => string | null;
  /** The project's directory; `named`: that of `--prefix`. Default: `cwd`. */
  readonly findPrefix?: (named: string | undefined) => Promise<string>;
  /** The connected registry by its own name; default: that of the realm. */
  readonly registry?: string;
}

/** npm's settings of one command. */
export interface NpmSettings extends NpmConfig {
  /** What npm said while it read them. */
  readonly said: readonly { readonly level: 'warn' | 'error'; readonly text: string }[];
  readonly npm: Pick<NpmConfigModules, 'getAuth' | 'redact' | 'redactLog'>;
  /** npm gives what it starts `NODE_ENV=production`, over the caller's. */
  readonly production: boolean;
}
export type NpmContext = CommandContext & {
  readonly config: NpmSettings;
  /** Where npm was called; `cwd` is the package it is asked in: its prefix or a member. */
  readonly calledFrom: string;
  /** `cwd` is a member of the monorepo whose root the settings are of. */
  readonly isMember?: boolean;
};

/** On demand: only a command that is npm reads them. */
export async function npmSettings(vfs: Vfs, source: NpmConfigSource): Promise<NpmSettings> {
  const { loadNpmConfig } = await import('./npm-config/npm-config-loader.ts');
  const config = await loadNpmConfig(vfs, source);
  return Object.assign(config, { production: leavesDevOut(config) });
}

/**
 * Whether a source of the settings, from the weakest up, leaves `dev` out: npm's `buildOmitList` sets
 * its `NODE_ENV` there for good. It reads them before `validate`: `production=0` is a word yet, and a
 * value has any shape an .npmrc gives it, so none of its own methods is called.
 */
function leavesDevOut(config: NpmConfig): boolean {
  const items = (value: unknown): unknown[] => [value].flat();
  const word = (value: unknown) =>
    items(value)
      .map((item) => (typeof item === 'object' ? '' : item))
      .join();
  let include = false;
  for (const { data } of config.data.values()) {
    let omit = Object.hasOwn(data, 'omit') && items(data.omit).includes('dev');
    if (Object.hasOwn(data, 'include')) include = items(data.include).includes('dev');
    if (/^prod(uction)?$/.test(word(data.only)) || data.production) omit = true;
    else if (data.production === false) include = true;
    if (/^dev/.test(word(data.also)) || data.dev) include = true;
    if (omit && !include) return true;
  }
  return false;
}

const READ = new Set([
  ...['registry', 'replace-registry-host', 'scope', 'userconfig', 'globalconfig', 'prefix'],
  // Of no address, it opens nothing.
  '_auth',
  ...['loglevel', 'ignore-scripts', 'legacy-peer-deps', 'strict-peer-deps', 'force'],
  'save-exact',
]);
const isAddressed = (name: string) => /^(?:@.+:registry|\/\/.+)$/.test(name);
/** Whether rifty's npm does what this option of npm says; a command may have some of its own. */
export const isReadSetting = (name: string): boolean => READ.has(name) || isAddressed(name);

export interface NpmWords {
  readonly operands: readonly string[];
  /** Each option of npm on the command line that is no setting, by its whole name. */
  readonly flags: readonly string[];
}

/** The command line as npm has read it, without the command. */
export function npmWords(config: NpmSettings): NpmWords {
  const flags: string[] = [];
  for (const [name, value] of Object.entries(config.data.get('cli')!.data)) {
    // npm takes the next word for an operand here, and may show it.
    if ((isAddressed(name) || name.startsWith('_')) && value === true)
      throw new Error(`--${name} needs its value after =`);
    // npm says it knows no such option, and goes on.
    if (isReadSetting(name) || !(name in config.definitions)) continue;
    if (typeof value === 'boolean') flags.push(value ? `--${name}` : `--no-${name}`);
    else for (const one of [value].flat()) flags.push(`--${name}=${String(one)}`);
  }
  return { operands: config.parsedArgv.remain.slice(1), flags };
}

/**
 * Whether npm saves a version exact. Its `save-prefix` flatten, over the sources from the weakest up,
 * writes `''` back into one that has `save-exact`: a `--no-save-exact` above does not undo it.
 */
export function savesExact(config: NpmSettings): boolean {
  let prefix: unknown;
  for (const { data } of config.data.values()) {
    const ownPrefix = Object.hasOwn(data, 'save-prefix');
    if (!ownPrefix && !Object.hasOwn(data, 'save-exact')) continue;
    // Each inherits from the one below.
    prefix = data['save-exact'] ? '' : ownPrefix ? data['save-prefix'] : prefix;
  }
  return prefix === '';
}

const OMIT_SETTINGS = ['omit', 'include', 'only', 'production', 'also', 'dev', 'optional'];

/**
 * What npm leaves out, and the setting that says so: `buildOmitList` of its `definitions.js`, which the
 * bundle has not. npm works it out at each source that has one of these, from the weakest up, and the
 * next inherits the result: `include` below a `production` above still puts back.
 */
function omitted(config: NpmSettings): ReadonlyMap<string, string> {
  let omit = new Map<string, string>();
  let include: string[] = [];
  for (const { data } of config.data.values()) {
    if (!OMIT_SETTINGS.some((key) => Object.hasOwn(data, key))) continue;
    if (Object.hasOwn(data, 'omit'))
      omit = new Map((data.omit as string[]).map((type) => [type, 'omit']));
    if (Object.hasOwn(data, 'include')) include = [...(data.include as string[])];
    const isOnly = /^prod(uction)?$/.test(String(data.only));
    if (isOnly || data.production) omit.set('dev', isOnly ? 'only' : 'production');
    else if (data.production === false) include.push('dev');
    if (/^dev/.test(String(data.also)) || data.dev) include.push('dev');
    if (data.optional === false) omit.set('optional', 'optional');
    else if (data.optional === true) include.push('optional');
    for (const type of include) omit.delete(type);
  }
  return omit;
}

/**
 * Of an install: a setting from a file or the environment that npm would act on and rifty's npm does
 * not, refused by name; one from a flag is refused with the other flags. Undefined: none.
 */
export function refusedInstallSetting(config: NpmSettings): string | undefined {
  for (const key of omitted(config).values()) {
    const from = config.find(key);
    if (from === null || from === 'cli') continue;
    const { source } = config.data.get(from)!;
    return `npm: rifty's npm does not do the setting '${key}', set in ${source}\n`;
  }
  return undefined;
}

/** npm takes no key that does not say whose it is. */
export function validateSettings(config: NpmSettings): void {
  try {
    config.validate();
  } catch (error) {
    // Of all addresses `validate` reads this one.
    if (error instanceof TypeError) throw new Error("the registry of npm's settings is not a URL");
    throw error;
  }
}

/** How the project wants its peers placed; undefined: as npm does by itself. */
export function npmTreeOptions(config: NpmSettings): NpmTreeOptions | undefined {
  const options = {
    legacyPeerDeps: !!config.get('legacy-peer-deps'),
    strictPeerDeps: !!config.get('strict-peer-deps'),
    force: !!config.get('force'),
  };
  return Object.values(options).includes(true) ? options : undefined;
}
