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
  return await loadNpmConfig(vfs, source);
}

const READ = new Set([
  ...['registry', 'replace-registry-host', 'scope', 'userconfig', 'globalconfig', 'prefix'],
  // Of no address, it opens nothing.
  '_auth',
  ...['loglevel', 'ignore-scripts', 'legacy-peer-deps', 'strict-peer-deps', 'force'],
  ...['save-exact', 'package-lock'],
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

/** Whether an install reads and writes package-lock.json; `npm ci` reads it whatever `package-lock` says. */
export const usesPackageLock = (config: NpmSettings, ci = false): boolean =>
  ci || config.get('package-lock') !== false;

/** What npm leaves out: `buildOmitList` of its `definitions.js`, which the bundle has not. */
function omitted(config: NpmSettings): readonly string[] {
  const include = [...((config.get('include') as string[] | undefined) ?? [])];
  const omit = [...((config.get('omit') as string[] | undefined) ?? [])];
  const production = config.get('production');
  if (/^prod(uction)?$/.test(String(config.get('only'))) || production) omit.push('dev');
  else if (production === false) include.push('dev');
  if (/^dev/.test(String(config.get('also'))) || config.get('dev')) include.push('dev');
  const optional = config.get('optional');
  if (optional === false) omit.push('optional');
  else if (optional === true) include.push('optional');
  return omit.filter((type) => !include.includes(type));
}

/**
 * Of an install: a setting from a file or the environment that npm would act on and rifty's npm does
 * not, refused by name; one from a flag is refused with the other flags. Undefined: none.
 */
export function refusedInstallSetting(config: NpmSettings): string | undefined {
  const from = (key: string) => {
    const where = config.find(key);
    return where === null || where === 'default' || where === 'cli' ? undefined : where;
  };
  const refuse = (key: string) => {
    const source = config.data.get(from(key)!)?.source;
    return `npm: rifty's npm does not do the setting '${key}', set in ${source}\n`;
  };
  const omitBy =
    omitted(config).length > 0 ? ['omit', 'production', 'only', 'optional'].find(from) : undefined;
  return omitBy && refuse(omitBy);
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
