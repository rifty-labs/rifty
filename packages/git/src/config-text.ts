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

/** Its place in the text; without a name, a section header. */
interface ConfigItem extends Omit<ConfigEntry, 'name'> {
  readonly name: string | undefined;
  readonly start: number;
  readonly end: number;
}

/** Blanks; a comment; `[section "subsection"]`; `name = value # comment` up to the end of its line. */
const ITEM =
  /[ \t\r\n]+|[#;][^\n]*|\[([a-z\d.-]+)(?:[ \t\r]+"((?:[^"\\\n]|\\[^\n])*)")?\]|([a-z][a-z\d-]*)[ \t]*(?:=((?:[^"\\\n#;]|\\(?:\r\n|\r(?!\n)|[^\r])|"(?:[^"\\\n]|\\(?:\r\n|\r(?!\n)|[^\r]))*")*)(?:[#;][^\n]*)?)?(?=\r?\n)/gisy;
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
    .replace(/\\\r?\n/g, '')
    .replace(/^[ \t\r]+/, '')
    .replace(/"|\\(.)/gs, (part, char?: string) => (char ? (ESCAPED[char] ?? part) : ''));
}

/**
 * Text git calls a bad config line is refused, but for a `\` before another letter: rifty itself wrote
 * values without escapes before.
 */
function configItems(config: string): ConfigItem[] {
  // The second one ends a line that a `\` at the end of the file goes on with.
  const text = `${config}\n\n`;
  const items: ConfigItem[] = [];
  let section = '';
  let subsection: string | undefined;
  for (let start = 0; start < text.length; start = ITEM.lastIndex) {
    ITEM.lastIndex = start;
    const item = ITEM.exec(text);
    if (!item) throw new NotImplementedError('git.config', text.slice(start).split(/\r?\n/, 1)[0]);
    const [, header, inner, name, written] = item;
    if (header !== undefined) {
      // The old header `[branch.main]` is `[branch "main"]`.
      const [first = '', ...old] = header.toLowerCase().split('.');
      section = first;
      if (inner !== undefined) old.push(inner.replace(/\\(.)/gs, '$1'));
      subsection = old.length ? old.join('.') : undefined;
    } else if (name === undefined) continue;
    const value = written === undefined ? undefined : plain(written);
    items.push({
      section,
      subsection,
      name: name?.toLowerCase(),
      value,
      start,
      end: ITEM.lastIndex,
    });
  }
  return items;
}

/** Every setting, in the order of the file. */
export function configEntries(config: string): ConfigEntry[] {
  return configItems(config).flatMap(({ section, subsection, name, value }) =>
    name === undefined ? [] : [{ section, subsection, name, value }],
  );
}

/** {@link configEntries} for what reads remotes and upstreams: one of theirs without a value stops git. */
export function linkEntries(config: string): ConfigEntry[] {
  const entries = configEntries(config);
  const bare = entries.find(
    ({ section, subsection, name, value }) =>
      value === undefined &&
      subsection !== undefined &&
      ((section === 'branch' && /^(remote|merge)$/.test(name)) ||
        (section === 'remote' && /^(url|fetch)$/.test(name))),
  );
  if (bare) throw new Error(`missing value for '${sectionOf(bare)}.${bare.name}'`);
  return entries;
}

/** `section.sub.section.name` in its parts, in the case they are given in. */
function keyParts(key: string): Omit<ConfigEntry, 'value'> {
  const [first, last] = [key.indexOf('.'), key.lastIndexOf('.')];
  return {
    section: key.slice(0, Math.max(first, 0)),
    subsection: first === last ? undefined : key.slice(first + 1, last),
    name: key.slice(last + 1),
  };
}
export const sectionOf = ({ section, subsection }: Omit<ConfigEntry, 'name' | 'value'>): string =>
  [section.toLowerCase(), ...(subsection === undefined ? [] : [subsection])].join('.');

/** The setting in force, or none; the last item of its section. */
function itemsOf(config: string, key: string) {
  const parts = keyParts(key);
  const inSection = configItems(config).filter((item) => sectionOf(item) === sectionOf(parts));
  const setting = inSection.filter(({ name }) => name === parts.name.toLowerCase()).at(-1);
  return { setting, last: inSection.at(-1) };
}

/** Every value of `key`, in the order of the file; a name without `=` is `true`, as git reads it. */
export function configValues(config: string, key: string): string[] {
  const parts = keyParts(key);
  return configEntries(config)
    .filter((entry) => sectionOf(entry) === sectionOf(parts))
    .filter(({ name }) => name === parts.name.toLowerCase())
    .map(({ value }) => value ?? 'true');
}

/** What `git config --get` prints: the last value of `key`. */
export function configValue(config: string, key: string): string | undefined {
  const { setting } = itemsOf(config, key);
  return setting && (setting.value ?? '');
}

/** `git_parse_maybe_bool`; `undefined`: no boolean to git. */
export function configBoolean(value: string): boolean | undefined {
  if (/^(true|yes|on)$/i.test(value)) return true;
  if (/^(false|no|off|)$/i.test(value)) return false;
  const [, number] = /^[-+]?(0x[\da-f]+|\d+)[kmg]?$/i.exec(value) ?? [];
  return number === undefined ? undefined : Number(number) !== 0;
}

/**
 * `config` after `git config <key> <value>`; of several values the last is replaced. `apart`: under a
 * new header at the end.
 */
export function configWith(config: string, key: string, value: string, apart = false): string {
  const { section, subsection, name } = keyParts(key);
  const valid = /^[a-z\d-]+$/i.test(section) && /^[a-z][a-z\d-]*$/i.test(name);
  if (!valid || subsection?.includes('\n')) throw new Error(`invalid key: ${key}`);
  const escape = (text: string) => text.replace(/[\\"]/g, '\\$&');
  const escaped = escape(value).replace(/\n/g, '\\n').replace(/\t/g, '\\t');
  const line = `${name} = ${/^ | $|[\r#;]/.test(value) ? `"${escaped}"` : escaped}`;

  let text = config === '' || config.endsWith('\n') ? config : `${config}\n`;
  const { setting, last } = itemsOf(text, key);
  if (apart && setting) {
    text = text.slice(0, setting.start).replace(/\n[ \t]*$/, '') + text.slice(setting.end);
  } else if (setting) return text.slice(0, setting.start) + line + text.slice(setting.end);
  else if (last && !apart) {
    const after = text.slice(last.end);
    const end = /^[ \t]*\r?\n/.test(after) ? '' : '\n';
    return `${text.slice(0, last.end)}\n\t${line}${end}${after}`;
  }
  const added = subsection === undefined ? section : `${section} "${escape(subsection)}"`;
  return `${text}[${added}]\n\t${line}\n`;
}

/**
 * `config` without the section `name`: from each of its headers to the next one. Here, unlike in a
 * lookup, git compares the section's name with case: `[Remote "o"]` is not `remote.o`.
 */
export const configWithout = (config: string, name: string): string =>
  withSections(config, name, () => '');

/** `config` with the header of the section `branch.<from>` made that of `branch.<to>`. */
export const configRenamed = (config: string, from: string, to: string): string =>
  withSections(config, `branch.${from}`, (text, header) => {
    const section = `[branch "${to.replace(/[\\"]/g, '\\$&')}"]`;
    return section + text.slice(header.end - header.start);
  });

function withSections(
  config: string,
  name: string,
  change: (text: string, header: ConfigItem) => string,
): string {
  const headers = configItems(config).filter((item) => item.name === undefined);
  return headers.reduceRight((text, header, i) => {
    const [section] = /[^["\s\]]+/.exec(text.slice(header.start)) ?? [];
    if (sectionOf(header) !== name || !name.startsWith(section ?? '')) return text;
    const end = headers[i + 1]?.start ?? config.length;
    const changed = change(config.slice(header.start, end), header);
    return text.slice(0, header.start) + changed + text.slice(end);
  }, config);
}
