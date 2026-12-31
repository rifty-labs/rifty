import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { CommandContext } from '@riftydev/shell';
import type { NpmContext } from './npm-config.ts';

const LEVELS = ['silent', 'error', 'warn', 'notice', 'http', 'info', 'verbose', 'silly'];
const DEFAULT = 'notice';
const SOURCES: Readonly<Record<string, string>> = {
  env: 'the environment',
  project: '.npmrc',
  user: '~/.npmrc',
};

/** npm exits 1 here without a word: it has no level to print the error at. */
export function validateLogLevel(config: NpmContext['config']): void {
  const level = String(config.get('loglevel') ?? DEFAULT);
  if (LEVELS.includes(level)) return;
  const from = config.find('loglevel') ?? '';
  throw new Error(
    `invalid loglevel '${level}' in ${SOURCES[from] ?? from}; it is one of ${LEVELS.join(', ')}`,
  );
}

/** What prints; no settings: npm's default level. */
export type NpmOutput = CommandContext & Partial<Pick<NpmContext, 'config'>>;

export interface NpmLog {
  readonly silent: boolean;
  /** npm's own stdout: progress, summary, script banner. */
  output(text: string): void;
  warn(text: string): void;
  /** A failure npm meets too. */
  error(text: string): void;
  /** rifty's own, at every level. */
  refusal(text: string): void;
}

/** What the built-in npm prints at its `loglevel`, redacted as npm's display does. */
export function npmLog(ctx: NpmOutput): NpmLog {
  const level = LEVELS.indexOf(String(ctx.config?.get('loglevel') ?? DEFAULT));
  const from = (least: string, stream: CommandContext['stdout']) => (text: string) => {
    if (level >= LEVELS.indexOf(least)) stream.write(ctx.config?.npm.redactLog(text) ?? text);
  };
  return {
    silent: level === 0,
    output: from('error', ctx.stdout),
    warn: from('warn', ctx.stderr),
    error: from('error', ctx.stderr),
    refusal: from('silent', ctx.stderr),
  };
}

const RIFTY_CODES = ['ENATIVEUNSUPPORTED', 'EBROKENLOCK', 'EINSTALLPATHCONFLICT'];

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
