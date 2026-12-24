import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { CommandContext } from '@riftydev/shell';
import type { Vfs } from '@riftydev/vfs';
import { npmConfigValue, npmEnvValue } from './npm-config.ts';

const LEVELS = ['silent', 'error', 'warn', 'notice', 'http', 'info', 'verbose', 'silly'];
const DEFAULT = 'notice';
const SHORTHANDS: Readonly<Record<string, string>> = {
  s: 'silent',
  silent: 'silent',
  q: 'warn',
  quiet: 'warn',
  d: 'info',
  dd: 'verbose',
  verbose: 'verbose',
  ddd: 'silly',
};

/** npm's `loglevel` flags: anywhere before `--`, the last one wins, any other next word is the value. */
export function takeLogLevel(args: readonly string[]): {
  /** `true`: `--loglevel` without a value. */
  readonly flag?: string | true;
  readonly rest: string[];
} {
  let flag: string | true | undefined;
  const rest: string[] = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === '--') return { flag, rest: [...rest, ...args.slice(index)] };
    const [, name = '', value] = /^--?([a-z]+)(?:=(.*))?$/s.exec(arg) ?? [];
    if (name === 'loglevel')
      flag = value ?? (args[index + 1] === '--' ? undefined : args[++index]) ?? true;
    else if (Object.hasOwn(SHORTHANDS, name) && value === undefined) flag = SHORTHANDS[name];
    else rest.push(arg);
  }
  return { flag, rest };
}

/**
 * The invocation at npm's `loglevel`: command line, `npm_config_loglevel`, the project's `.npmrc`.
 * A level the environment does not name goes into it, for {@link npmLog} and the scripts; the default
 * only where the other sources say otherwise (npm's `set-envs.js`). Null: refused, and said so.
 */
export async function atLogLevel(
  vfs: Vfs,
  ctx: CommandContext,
  flag: string | true | undefined,
): Promise<CommandContext | null> {
  const flagged = typeof flag === 'string' && LEVELS.includes(flag) ? flag : undefined;
  const set = await npmConfigValue(vfs, ctx, 'loglevel');
  if (flagged === undefined && set !== undefined && !LEVELS.includes(set.value)) {
    // npm exits 1 here too, without a word: it has no level to print the error at.
    ctx.stderr.write(
      `npm: invalid loglevel '${set.value}' in ${set.from}; it is one of ${LEVELS.join(', ')}\n`,
    );
    return null;
  }
  const level = flagged ?? set?.value ?? DEFAULT;
  const known =
    level === DEFAULT
      ? (set?.value ?? DEFAULT) === DEFAULT
      : flagged === undefined && set?.from === 'the environment';
  // Written last: of two spellings the last one counts.
  const { npm_config_loglevel: _, ...env } = ctx.env;
  const leveled = known ? ctx : { ...ctx, env: { ...env, npm_config_loglevel: level } };
  if (flag !== undefined && flagged === undefined) {
    const { warn } = npmLog(leveled);
    warn(`npm warn invalid config loglevel=${JSON.stringify(flag)} set in command line options\n`);
    warn(`npm warn invalid config Must be one of: ${LEVELS.join(', ')}\n`);
  }
  return leveled;
}

/** npm prints nothing of its own at this level. */
export const isSilent = (env: CommandContext['env']): boolean =>
  npmEnvValue(env, 'loglevel') === 'silent';

export interface NpmLog {
  readonly silent: boolean;
  /** npm's own stdout: progress, summary, script banner. */
  output(text: string): void;
  warn(text: string): void;
  /** A failure npm meets too. rifty's own refusals go to `ctx.stderr`, at every level. */
  error(text: string): void;
}

/** What the built-in npm prints at the level {@link atLogLevel} left in the env. */
export function npmLog(ctx: Pick<CommandContext, 'env' | 'stdout' | 'stderr'>): NpmLog {
  const level = LEVELS.indexOf(npmEnvValue(ctx.env, 'loglevel') ?? DEFAULT);
  const from = (least: string, stream: CommandContext['stdout']) => (text: string) => {
    if (level >= LEVELS.indexOf(least)) stream.write(text);
  };
  return {
    silent: isSilent(ctx.env),
    output: from('error', ctx.stdout),
    warn: from('warn', ctx.stderr),
    error: from('error', ctx.stderr),
  };
}

const RIFTY_CODES = [
  'ENATIVEUNSUPPORTED',
  'EBROKENLOCK',
  'EINSTALLPATHCONFLICT',
  'EOPTIONALNOTFETCHED',
];

/** Whether npm would have failed too, and so would print nothing at `silent`. */
export function isNpmFailure(error: unknown): boolean {
  // Eddy's failure, then the registry's.
  if (error instanceof AggregateError) return isNpmFailure(error.errors.at(-1));
  if (!(error instanceof Error) || error instanceof NotImplementedError) return false;
  // `fetch` fails with a TypeError, an answer that is not JSON with a SyntaxError.
  return (
    ['Error', 'TypeError', 'SyntaxError'].includes(error.name) &&
    !RIFTY_CODES.includes((error as { code?: string }).code ?? '')
  );
}
