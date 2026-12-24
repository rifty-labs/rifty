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
    .replace(/(?<![ \t\r])[ \t\r]+$/, '')
    .replace(/\\\n/g, '')
    .replace(/^[ \t\r]+/, '')
    .replace(/"|\\(.)/gs, (part, char?: string) => (char ? (ESCAPED[char] ?? part) : ''));
}

/**
 * Every setting, in the order of the file. Text git calls a bad config line is refused, but for a
 * `\` before another letter: isomorphic-git writes the url of a remote without escapes.
 */
export function configEntries(config: string): ConfigEntry[] {
  // The second one ends a line that a `\` at the end of the file goes on with.
  const text = `${config.replace(/\r\n/g, '\n')}\n\n`;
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

/** `section.sub.section.name` in its parts. */
function keyParts(key: string): Omit<ConfigEntry, 'value'> {
  const [first, last] = [key.indexOf('.'), key.lastIndexOf('.')];
  return {
    section: key.slice(0, first).toLowerCase(),
    subsection: first === last ? undefined : key.slice(first + 1, last),
    name: key.slice(last + 1).toLowerCase(),
  };
}

/** What `git config --get` prints: the last value of `key`. */
export function configValue(config: string, key: string): string | undefined {
  const { section, subsection, name } = keyParts(key);
  const same = (entry: ConfigEntry) =>
    entry.section === section && entry.subsection === subsection && entry.name === name;
  const found = configEntries(config).filter(same).at(-1);
  return found && (found.value ?? '');
}

/** `key` and `value` as isomorphic-git has to put them down for git to read the same back. */
export function configWritten(key: string, value: string): { path: string; value: string } {
  const escape = (text: string) => text.replace(/[\\"]/g, '\\$&');
  const { subsection } = keyParts(key);
  const path =
    subsection === undefined
      ? key
      : key.replace(`.${subsection}.`, () => `.${escape(subsection)}.`);
  const text = escape(value).replace(/\n/g, '\\n').replace(/\t/g, '\\t');
  // It puts quotes around a `#` or `;` itself.
  const quoted = /^ | $|\r/.test(value) && !/[#;]/.test(value);
  return { path, value: quoted ? `"${text}"` : text };
}
