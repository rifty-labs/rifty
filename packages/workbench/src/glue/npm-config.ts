import type { NpmTreeOptions } from '@riftydev/npm-client';
import type { CommandContext } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import type { NpmConfig, NpmConfigModules } from './npm-config/generated/npm-config.js';

export const NPM_REGISTRY = 'https://registry.npmjs.org/';

/** Where npm runs; its paths are a program's. */
export interface NpmConfigSource {
  readonly cwd: string;
  /** The project; default: `cwd`. */
  readonly prefix?: string;
  /** `--prefix`: npm takes it for the global one too. */
  readonly isGlobalPrefix?: boolean;
  readonly env?: Readonly<Record<string, string>>;
  /** The flags of {@link splitSettings}. */
  readonly args?: readonly string[];
  /** Where a file is in `vfs`; null: out of reach. */
  readonly toOwner?: (path: string) => string | null;
}

/** npm's settings of one command. */
export interface NpmSettings extends NpmConfig {
  readonly args: readonly string[];
  /** What npm said while it read them. */
  readonly said: readonly { readonly level: 'warn' | 'error'; readonly text: string }[];
  readonly npm: Pick<NpmConfigModules, 'getAuth' | 'redact'>;
}
export type NpmContext = CommandContext & { readonly config?: NpmSettings };

/** On demand: only a command that is npm reads them. */
export async function npmSettings(vfs: Vfs, source: NpmConfigSource): Promise<NpmSettings> {
  const { loadNpmConfig } = await import('./npm-config/npm-config-loader.ts');
  return await loadNpmConfig(vfs, source);
}

/** Those the command was started with. */
export const settingsOf = async (vfs: Vfs, { config, cwd, env }: NpmContext) =>
  config ?? (await npmSettings(vfs, { cwd, env }));

/** npm takes no key that does not say whose it is, and no registry that is not a URL. */
export function validateSettings(config: NpmSettings): void {
  try {
    config.validate();
  } catch (error) {
    // Not Node's own words: they quote the text.
    if (!(error instanceof TypeError)) throw error;
    throw new Error("the registry of npm's settings is not a URL");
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

/** nopt's reading of the options {@link NpmSettings} has the values of; the shorthands of `loglevel`
 * are options here. */
const BOOLEANS = /^(?:no-)*(?:ignore-scripts|legacy-peer-deps|strict-peer-deps|force)$/;
const LOG_LEVEL = /^(?:s|silent|q|quiet|d|dd|ddd|verbose)$/;
const WITH_VALUE =
  /^(?:loglevel|reg|registry|replace-registry-host|scope|userconfig|globalconfig)$/;
/** npm takes a key that is not its own only with `=`. */
const ANY_KEY = /^(?:@[^=]+:registry|\/\/[^=]+)$/;

/** The settings rifty reads, each with its value in one word, and the other arguments. npm finds them
 * anywhere before `--`. */
export function splitSettings(args: readonly string[]): {
  readonly settings: readonly string[];
  readonly rest: readonly string[];
} {
  const settings: string[] = [];
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') {
      rest.push(...args.slice(index));
      break;
    }
    const [, name = '', value] = /^-+([^=]+)(?:=(.*))?$/s.exec(arg) ?? [];
    const next = args[index + 1];
    const isFlag = (text?: string) => text === 'true' || text === 'false';
    if (BOOLEANS.test(name) || arg === '-f') {
      const isNext = value === undefined && isFlag(next);
      if (isNext) index += 1;
      // Any other text after `=` is the next word.
      if (value && !isFlag(value)) rest.push(value);
      const said = isNext ? next : isFlag(value) ? value : true;
      settings.push(`--${arg === '-f' ? 'force' : name}=${said}`);
    } else if (WITH_VALUE.test(name) && value === undefined) {
      const isAlone =
        next === undefined || next === '--' || (name === 'scope' && next.startsWith('-'));
      settings.push(isAlone ? arg : `${arg}=${args[++index]}`);
    } else if (
      (value === undefined ? LOG_LEVEL : ANY_KEY).test(name) ||
      (value !== undefined && WITH_VALUE.test(name))
    )
      settings.push(arg);
    else rest.push(arg);
  }
  return { settings, rest };
}

/** Of the command line, what may be printed: no value of a key, no `user:pass@`. */
export const withoutKey = (text: string): string =>
  text
    .replace(
      /((?:(?<![^\s"'])-+|npm_config_)(?:[^\s=]*:)?_\w+(?:=|\s+))("[^"]*"|'[^']*'|\S+)/gi,
      '$1***',
    )
    .replace(/:\/\/[^/\s@]*@/g, '://***@');

/** npm takes the value of `--cpu` after `=` or as the next word. */
export function joinFlagValues(args: readonly string[]): string[] {
  return args.flatMap((word, index) => {
    if (args[index - 1] === '--cpu') return [];
    return word === '--cpu' ? [`--cpu=${args[index + 1] ?? ''}`] : [word];
  });
}
