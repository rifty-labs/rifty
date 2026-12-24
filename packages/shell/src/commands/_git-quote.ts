import type { makeGit } from '@riftydev/git';
import { GitUsageError } from './_git-options.ts';

const ESCAPES: Record<string, string> = {
  '\x07': '\\a',
  '\b': '\\b',
  '\t': '\\t',
  '\n': '\\n',
  '\v': '\\v',
  '\f': '\\f',
  '\r': '\\r',
  '"': '\\"',
  '\\': '\\\\',
};

/** A path as git prints it; `high` escapes the bytes past ASCII too (`core.quotePath`). */
export function quotePath(path: string, high: boolean): string {
  const octal = (char: string): string =>
    [...new TextEncoder().encode(char)]
      .map((byte) => `\\${byte.toString(8).padStart(3, '0')}`)
      .join('');
  let out = '';
  for (const char of path) {
    const plain = (char >= ' ' && char < '\x7f') || (char > '\x7f' && !high);
    out += ESCAPES[char] ?? (plain ? char : octal(char));
  }
  return out === path ? path : `"${out}"`;
}

/** git's reading of a yes or no in `.git/config`, undefined for another word. */
export function yes(value: string): boolean | undefined {
  if (/^[-+]?\d+$/.test(value)) return Number(value) !== 0;
  if (/^(true|yes|on)$/i.test(value)) return true;
  return /^(false|no|off|)$/i.test(value) ? false : undefined;
}

/** `core.quotePath`, for {@link quotePath}. */
export async function quotesHigh(
  g: Pick<ReturnType<typeof makeGit>, 'getConfig'>,
): Promise<boolean> {
  const value = (await g.getConfig('core.quotePath', 'true')) ?? 'true';
  const high = yes(value);
  if (high !== undefined) return high;
  throw new GitUsageError(`bad boolean config value '${value}' for 'core.quotepath'`, 128);
}
