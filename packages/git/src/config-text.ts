/** The text of a git config file as git's own reader (`config.c`) takes it apart. */
import { NotImplementedError } from '@riftydev/io';

export interface ConfigEntry {
  /** In lower case, as `name`: git compares both without case. */
  readonly section: string;
  readonly subsection: string | undefined;
  readonly name: string;
  /** `undefined`: a name without `=`, which git reads as `true`. */
  readonly value: string | undefined;
}

/** Blanks; a comment; `[section "subsection"]`; `name = value # comment` up to the end of its line. */
const ITEM =
  /[ \t\r\n]+|[#;][^\n]*|\[([a-z\d.-]+)(?:[ \t\r]+"((?:[^"\\\n]|\\[^\n])*)")?\]|([a-z][a-z\d-]*)[ \t]*(?:=((?:[^"\\\n#;]|\\.|"(?:[^"\\\n]|\\.)*")*)(?:[#;][^\n]*)?)?(?=\n)/gisy;
const ESCAPED: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  b: '\b',
  '\\': '\\',
  '"': '"',
};

function plain(written: string): string {
  return written
    .replace(/[ \t\r]+$/, '')
    .replace(/\\\n/g, '')
    .replace(/^[ \t\r]+/, '')
    .replace(/"|\\(.)/gs, (part, char?: string) => (char ? (ESCAPED[char] ?? part) : ''));
}

/**
 * Every setting, in the order of the file. Text git calls a bad config line is refused, but for a
 * `\` before another letter: `git config` here writes values without escapes.
 */
export function configEntries(config: string): ConfigEntry[] {
  const text = `${config.replace(/\r\n/g, '\n')}\n`;
  const entries: ConfigEntry[] = [];
  let section = '';
  let subsection: string | undefined;
  for (let at = 0; at < text.length; at = ITEM.lastIndex) {
    ITEM.lastIndex = at;
    const item = ITEM.exec(text);
    if (!item) throw new NotImplementedError('git.config', text.slice(at).split('\n', 1)[0]);
    const [, header, inner, name, written] = item;
    if (header !== undefined) {
      section = header.toLowerCase();
      subsection = inner?.replace(/\\(.)/gs, '$1');
    } else if (name !== undefined) {
      const value = written === undefined ? undefined : plain(written);
      entries.push({ section, subsection, name: name.toLowerCase(), value });
    }
  }
  return entries;
}
