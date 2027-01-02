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

/** A BOM at the start; blanks; a comment; `[section "subsection"]`; `name = value # comment` up to the end of its line. */
const ITEM =
  /^\uFEFF|[ \t\r\n]+|[#;][^\n]*|\[([a-z\d.-]+)(?:[ \t\r]+"((?:[^"\\\n]|\\[^\n])*)")?\]|([a-z][a-z\d-]*)[ \t]*(?:=((?:[^"\\\n#;]|\\(?:\r\n|\r(?!\n)|[^\r])|"(?:[^"\\\n]|\\(?:\r\n|\r(?!\n)|[^\r]))*")*)(?:[#;][^\n]*)?)?(?=\r?\n)/gisy;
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

const SHARED = '.git/config';

/**
 * Text git calls a bad config line is refused. In `.git/config` not a `\` before another letter:
 * isomorphic-git before 1.45 wrote the url of a remote without escapes.
 */
function configItems(config: string, file = SHARED): ConfigItem[] {
  // The second one ends a line that a `\` at the end of the file goes on with.
  const text = `${config}\n\n`;
  const items: ConfigItem[] = [];
  let section = '';
  let subsection: string | undefined;
  for (let start = 0; start < text.length; start = ITEM.lastIndex) {
    ITEM.lastIndex = start;
    const item = ITEM.exec(text);
    // By its number, as git: the address in it may have a password.
    const unknown =
      file !== SHARED &&
      /^(?:\\(?:["\\ntb\n]|\r\n)|[^\\])*\\(?!["\\ntb\n]|\r\n)/.test(item?.[4] ?? '');
    if (!item || unknown) {
      const line = text.slice(0, start).split('\n').length;
      throw new NotImplementedError('git.config', `bad config line ${line} in file ${file}`);
    }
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
  return settingsOf(configItems(config));
}
/** {@link configEntries} of a file other than `.git/config`, by its stricter grammar. */
export const fileEntries = (config: string, file: string): ConfigEntry[] =>
  settingsOf(configItems(config, file));

/** Files git reads one after another: a setting before the first header of one is in no section. */
export function joinedConfig(files: readonly (readonly [text: string, file?: string])[]): string {
  return files
    .map(([text, file], i) => {
      if (i === 0) return text;
      const [first, ...rest] = configItems(text, file);
      if (first?.name === undefined) return text.replace(/^\uFEFF/, '');
      // No key of git's is without a section: none to read.
      return text.slice(rest.find(({ name }) => name === undefined)?.start ?? text.length);
    })
    .join('\n\n');
}
/** `include.path` and `includeif.<condition>.path`; `end`: where the setting ends, `line`: its last line. */
export function includeItems(config: string, file: string) {
  return configItems(config, file).flatMap(({ section, subsection, name, value, end }) => {
    const include = section === 'include' ? subsection === undefined : section === 'includeif';
    if (!include || name !== 'path' || (section === 'includeif' && subsection === undefined))
      return [];
    const at = Math.min(end, config.length);
    const line = config.slice(0, at).split('\n').length;
    return [{ section, condition: subsection, value, end: at, line }];
  });
}
const settingsOf = (items: ConfigItem[]): ConfigEntry[] =>
  items.flatMap(({ section, subsection, name, value }) =>
    name === undefined ? [] : [{ section, subsection, name, value }],
  );

/** What git wants a value of when it reads remotes and upstreams. */
const VALUED =
  /^(branch\..*\.(remote|merge|pushremote)|remote\..*\.(url|pushurl|fetch|push|receivepack|uploadpack|tagopt|proxy|proxyauthmethod|vcs|followremotehead)|remote\.pushdefault)$/s;

/** {@link configEntries} for what reads remotes and upstreams: one of theirs without a value stops git. */
export function linkEntries(config: string, file?: string): ConfigEntry[] {
  const entries = settingsOf(configItems(config, file));
  const keys = entries.map((entry) => `${sectionOf(entry)}.${entry.name}`);
  const bare = keys.find((key, i) => entries[i]?.value === undefined && VALUED.test(key));
  if (bare) throw new Error(`missing value for '${bare}'`);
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
/** The key as git names it when it refuses one. */
export function keyName(key: string): string {
  const parts = keyParts(key);
  return `${sectionOf(parts)}.${parts.name.toLowerCase()}`;
}
/** Joined, since git reads the old header `[branch.main]` as `[branch "main"]`. */
export const sectionOf = ({ section, subsection }: Omit<ConfigEntry, 'name' | 'value'>): string =>
  [section.toLowerCase(), ...(subsection === undefined ? [] : [subsection])].join('.');

/** The setting in force, or none; the last item of its section. */
function itemsOf(config: string, key: string) {
  const parts = keyParts(key);
  const inSection = configItems(config).filter((item) => sectionOf(item) === sectionOf(parts));
  const setting = inSection.filter(({ name }) => name === parts.name.toLowerCase()).at(-1);
  return { setting, last: inSection.at(-1) };
}

/** What `git config --get-all` prints; `bare` for a name without `=`. */
export function configValues(config: string, key: string, bare = ''): string[] {
  const { section, subsection, name } = keyParts(key);
  const at = sectionOf({ section, subsection });
  return configEntries(config)
    .filter((entry) => sectionOf(entry) === at && entry.name === name.toLowerCase())
    .map(({ value }) => value ?? bare);
}

/** What `git config --get` prints: the last value of `key`; `bare` for a name without `=`. */
export function configValue(config: string, key: string, bare = ''): string | undefined {
  const { setting } = itemsOf(config, key);
  return setting && (setting.value ?? bare);
}

/** Of 32 bits; NaN: it does not fit; undefined: it is none. */
export function integer(value: string): number | undefined {
  const [, sign, octal, digits, unit] =
    /^\s*([-+]?)(?:(0[0-7]*)|(0x[\da-f]+|[1-9]\d*))([kmg]?)$/i.exec(value) ?? [];
  if (unit === undefined) return undefined;
  const size = 1024 ** ' kmg'.indexOf(unit.toLowerCase() || ' ');
  const number = (octal ? Number.parseInt(octal, 8) : Number(digits)) * size;
  if (number >= 2 ** 31 + Number(sign === '-')) return Number.NaN;
  return sign === '-' ? -number : number;
}

/** The number git reads, else its words on it. */
export function configNumber(value: string, key: string, where = ''): number {
  const number = integer(value);
  if (number !== undefined && !Number.isNaN(number)) return number;
  const why = number === undefined ? 'invalid unit' : 'out of range';
  throw new Error(`bad numeric config value '${value}' for '${key}'${where}: ${why}`);
}

/** git's reading of a yes or no; undefined for another word. */
export function configBoolean(value: string): boolean | undefined {
  const number = integer(value);
  if (number !== undefined) return Number.isNaN(number) ? undefined : number !== 0;
  if (/^(true|yes|on)$/i.test(value)) return true;
  return /^(false|no|off|)$/i.test(value) ? false : undefined;
}

const escaped = (text: string): string => text.replace(/[\\"]/g, '\\$&');

/** The header of a section, as git writes it. */
export const headerText = (section: string, subsection: string | undefined): string =>
  subsection === undefined ? `[${section}]` : `[${section} "${escaped(subsection)}"]`;

/** A setting, as git writes it. */
export function settingText(name: string, value: string): string {
  const body = escaped(value).replace(/\n/g, '\\n').replace(/\t/g, '\\t');
  return `${name} = ${/^ | $|[\r#;]/.test(value) ? `"${body}"` : body}`;
}

/** Append at the end of the section with --add, otherwise replace the last setting. */
export function configWith(config: string, key: string, value: string, add = false): string {
  const { section, subsection, name } = keyParts(key);
  const valid = /^[a-z\d-]+$/i.test(section) && /^[a-z][a-z\d-]*$/i.test(name);
  if (!valid || subsection?.includes('\n')) throw new Error(`invalid key: ${key}`);
  const line = settingText(name, value);

  const text = config === '' || config.endsWith('\n') ? config : `${config}\n`;
  const { setting, last } = itemsOf(text, key);
  if (setting && !add) return text.slice(0, setting.start) + line + text.slice(setting.end);
  if (last) {
    const after = text.slice(last.end);
    const end = /^[ \t]*\r?\n/.test(after) ? '' : '\n';
    return `${text.slice(0, last.end)}\n\t${line}${end}${after}`;
  }
  return `${text}${headerText(section, subsection)}\n\t${line}\n`;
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
    return headerText('branch', to) + text.slice(header.end - header.start);
  });

/** As git, which finds a section to change by its lines: a header after something else is not one. */
function withSections(
  config: string,
  name: string,
  change: (text: string, header: ConfigItem) => string,
): string {
  const headers = configItems(config).filter((item) => item.name === undefined);
  return headers.reduceRight((text, header, i) => {
    const [section] = /[^["\s\]]+/.exec(text.slice(header.start)) ?? [];
    if (sectionOf(header) !== name || !name.startsWith(section ?? '')) return text;
    const line = config.lastIndexOf('\n', header.start) + 1;
    if (config.slice(line, header.start).trim() !== '') return text;
    const end = headers[i + 1]?.start ?? config.length;
    const changed = change(config.slice(header.start, end), header);
    return text.slice(0, header.start) + changed + text.slice(end);
  }, config);
}
