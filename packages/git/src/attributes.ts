/**
 * The attributes of a path, as `git help gitattributes` says and `git check-attr` 2.53 answers:
 * `$GIT_DIR/info/attributes` first, then `.gitattributes` from the path's directory up to the top;
 * in one file the last matching line wins; a macro (`binary`, `[attr]` lines of the top file and of
 * info/attributes) set to true brings its own.
 * Not read: `core.attributesFile`, `~/.config/git/attributes` and the system file: the weakest,
 * rifty reads no global config. A line git refuses with a warning is passed over without one.
 */
import { joinPath } from '@riftydev/vfs/internal';
import { absentOnProbe } from './exact-read-failures.ts';
import type { GitFs } from './fs-adapter.ts';
import { byteText, pathText, readPattern, take } from './wildmatch.ts';

/** `true` set, `false` unset (`-a`), `null` unspecified (`!a`), else its value. */
export type AttributeValue = boolean | null | string;
type States = readonly (readonly [name: string, value: AttributeValue])[];

interface Line {
  matches(path: string): boolean;
  readonly states: States;
}

interface Frame {
  readonly lines: readonly Line[];
  readonly macros: ReadonlyMap<string, States>;
}

/** The bytes of a `.gitattributes` (path from the top) where the operation takes it; undefined: none. */
export type AttributeSource = (file: string) => Promise<Uint8Array | undefined>;

const BUILT_IN = new Map<string, States>([
  [
    'binary',
    [
      ['diff', false],
      ['merge', false],
      ['text', false],
    ],
  ],
]);
const NAME = /^[A-Za-z0-9_.][-A-Za-z0-9_.]*$/;
const usable = (name: string) => NAME.test(name) && !name.startsWith('builtin_');
// A longer line is refused by git, as a file of 100 MiB or more.
const LONGEST_LINE = 2048;
const LARGEST_FILE = 100 * 1024 * 1024;
const ESCAPES: Readonly<Record<string, string>> = {
  a: '\x07',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
  '\\': '\\',
  '"': '"',
};

/** A pattern in C quotes; undefined where it is not one, and the line is read as it stands. */
function unquoted(line: string): { text: string; end: number } | undefined {
  let text = '';
  for (let at = 1; at < line.length; at++) {
    const char = line[at] as string;
    if (char === '"') return { text, end: at + 1 };
    if (char !== '\\') {
      text += char;
      continue;
    }
    const next = line[++at] ?? '';
    const octal = /^[0-3][0-7]{2}/.exec(line.slice(at, at + 3));
    if (octal) {
      text += String.fromCharCode(Number.parseInt(octal[0], 8));
      at += 2;
    } else if (ESCAPES[next] !== undefined) text += ESCAPES[next];
    else return undefined;
  }
  return undefined;
}

function readStates(words: readonly string[]): States | undefined {
  const states: [string, AttributeValue][] = [];
  for (const word of words) {
    const sign = word[0] === '-' || word[0] === '!' ? word[0] : '';
    const equals = word.indexOf('=');
    const name = word.slice(sign.length, equals < 0 ? undefined : equals);
    if (!usable(name)) return undefined;
    const value = sign === '-' ? false : sign === '!' ? null : equals < 0 || word.slice(equals + 1);
    states.push([name, value]);
  }
  return states;
}

/** `base`: the directory of the file, from the top, without a closing `/`. */
function readFrame(data: Uint8Array, base: string, macrosHere: boolean): Frame {
  const lines: Line[] = [];
  const macros = new Map<string, States>();
  if (data.length >= LARGEST_FILE) return { lines, macros };
  const text = byteText(data)
    .replace(/\0.*/g, '')
    .replace(/^\xef\xbb\xbf/, '');
  for (const raw of text.split('\n')) {
    if (raw.length >= LONGEST_LINE) continue;
    const line = raw.replace(/^[ \t\r]+/, '');
    if (!line || line.startsWith('#')) continue;
    const quoted = line.startsWith('"') ? unquoted(line) : undefined;
    const end = quoted?.end ?? line.search(/[ \t\r]|$/);
    const pattern = quoted?.text ?? line.slice(0, end);
    const words = line
      .slice(end)
      .split(/[ \t\r]+/)
      .filter(Boolean);
    if (pattern.length > 6 && pattern.startsWith('[attr]')) {
      const name = pattern.slice(6);
      const states = macrosHere && usable(name) ? readStates(words) : undefined;
      if (states) macros.set(name, states);
      continue;
    }
    const states = readStates(words);
    const matches = states && matcher(pattern, base);
    if (matches) lines.push({ matches, states });
  }
  return { lines, macros };
}

/** Undefined: git passes the line over (`!pattern`) or it names no file (`dir/`). */
function matcher(pattern: string, base: string): Line['matches'] | undefined {
  if (pattern.startsWith('!') || pattern.endsWith('/')) return undefined;
  const wholePath = pattern.includes('/');
  const pieces = readPattern(pattern.startsWith('/') ? pattern.slice(1) : pattern, false);
  if (!pieces?.length) return undefined;
  const from = base ? base.length + 1 : 0;
  return (path) => take(pieces, path, wholePath ? from : path.lastIndexOf('/') + 1);
}

/** One operation, one direction (where a `.gitattributes` is taken from): each file read once. */
export class Attributes {
  readonly #source: AttributeSource;
  readonly #readInfo: () => Promise<Frame>;
  #info: Promise<Frame> | undefined;
  readonly #frames = new Map<string, Promise<Frame>>();

  /** `fs`, `gitdir`: for `info/attributes`. */
  constructor(fs: GitFs, gitdir: string, source: AttributeSource) {
    this.#source = source;
    this.#readInfo = async () => {
      const file = joinPath(gitdir, 'info/attributes');
      const stat = await fs.promises.stat(file).catch(absentOnProbe);
      if (!stat || !stat.isFile()) return readFrame(new Uint8Array(), '', true);
      return readFrame((await fs.promises.readFile(file)) as Uint8Array, '', true);
    };
  }

  /** The attributes git gives the file `path` (from the top, `/` between names). */
  async of(path: string): Promise<ReadonlyMap<string, AttributeValue>> {
    const names = path.split('/').slice(0, -1);
    const directories = names.map((_, n) => names.slice(0, n + 1).join('/'));
    const frames = await Promise.all(['', ...directories].map((base) => this.#frame(base)));
    this.#info ??= this.#readInfo();
    const strongest = [await this.#info, ...frames.reverse()];
    const macros = new Map(BUILT_IN);
    for (const { macros: own } of [...strongest].reverse())
      for (const entry of own) macros.set(...entry);
    const text = pathText(path, false);
    const found = new Map<string, AttributeValue>();
    // The first word for a name stands; a macro's words stand behind it.
    const settle = (states: States) => {
      for (const [name, value] of [...states].reverse()) {
        if (found.has(name)) continue;
        found.set(name, value);
        const brings = value === true ? macros.get(name) : undefined;
        if (brings) settle(brings);
      }
    };
    for (const { lines } of strongest)
      for (const line of [...lines].reverse()) if (line.matches(text)) settle(line.states);
    return found;
  }

  #frame(base: string): Promise<Frame> {
    let frame = this.#frames.get(base);
    if (!frame) {
      const file = base ? `${base}/.gitattributes` : '.gitattributes';
      frame = this.#source(file).then((data) => readFrame(data ?? new Uint8Array(), base, !base));
      this.#frames.set(base, frame);
    }
    return frame;
  }
}
