/**
 * `grep` as GNU grep 3.12 in `C.UTF-8`: basic (`-G`), extended (`-E`) and fixed (`-F`) patterns,
 * the output, context, name and file-selection options below, exit 0 / 1 / 2. Options it lacks
 * (`-P`, `-z`, `-b` …) and back-references are refused by name before any output.
 */

import { NotImplementedError } from '@riftydev/io';
import { VfsError } from '@riftydev/vfs/internal';
import type { CommandContext, ShellCommand } from '../types.ts';
import { fnmatch } from './_fnmatch.ts';
import { type OptionTable, getopt, tryHelp } from './_getopt.ts';
import { decodeText, encodeText, hasStrayByte, looseText } from './_line-text.ts';
import { osc8FileLink } from './_osc8.ts';
import {
  type ParsedPattern,
  PatternError,
  type RegexNode,
  literalNode,
  parsePattern,
} from './_posix-regex.ts';
import { type LineMatcher, lineMatcher, requiredTexts } from './_regex-match.ts';
import { commandFileSystem, readAllStdin, readPath, resolve, strerror } from './_shared.ts';
import { walk } from './_walk.ts';

const USAGE = 'Usage: grep [OPTION]... PATTERNS [FILE]...';
const OPTIONS: OptionTable = {
  short: '0123456789A:B:C:D:EFGHILPTUVZabcd:e:f:hilm:noqrRsuvwxyz',
  // In GNU's order: an ambiguous one lists them.
  long: {
    'basic-regexp': 'G',
    'extended-regexp': 'E',
    'fixed-regexp': 'F',
    'fixed-strings': 'F',
    'perl-regexp': 'P',
    'after-context': 'A:',
    'before-context': 'B:',
    'binary-files': '--binary-files:',
    'line-buffered': '--line-buffered',
    'byte-offset': 'b',
    context: 'C:',
    color: '--color::',
    colour: '--color::',
    count: 'c',
    devices: 'D:',
    directories: 'd:',
    exclude: '--exclude:',
    'exclude-from': '--exclude-from:',
    'exclude-dir': '--exclude-dir:',
    file: 'f:',
    'files-with-matches': 'l',
    'files-without-match': 'L',
    'group-separator': '--group-separator:',
    help: '--help',
    include: '--include:',
    'ignore-case': 'i',
    'no-ignore-case': '--no-ignore-case',
    'initial-tab': 'T',
    label: '--label:',
    'line-number': 'n',
    'line-regexp': 'x',
    'max-count': 'm:',
    'no-filename': 'h',
    'no-group-separator': '--no-group-separator',
    'no-messages': 's',
    null: 'Z',
    'null-data': 'z',
    'only-matching': 'o',
    quiet: 'q',
    recursive: 'r',
    'dereference-recursive': 'R',
    regexp: 'e:',
    'invert-match': 'v',
    silent: 'q',
    text: 'a',
    binary: 'U',
    version: 'V',
    'with-filename': 'H',
    'word-regexp': 'w',
  },
  usage: USAGE,
};

/** `--include` / `--exclude`, in the order given. */
interface NameRule {
  readonly include: boolean;
  readonly matches: (name: string) => boolean;
}

interface Opts {
  syntax: 'G' | 'E' | 'F';
  syntaxGiven: boolean;
  /** The patterns, one per line of `-e` and `-f`; `null`: the first operand is they. */
  patterns: string[] | null;
  ignoreCase: boolean;
  invert: boolean;
  whole: 'word' | 'line' | null;
  lineNumber: boolean;
  onlyMatching: boolean;
  /** What is printed for a file in place of its lines. */
  summary: 'none' | 'count' | 'matching' | 'not-matching';
  quiet: boolean;
  noMessages: boolean;
  names: boolean | undefined;
  recursive: boolean;
  /** `-R`: links met in the tree are followed. */
  dereference: boolean;
  before: number;
  after: number;
  /** A context option was given, `-A 0` too: groups of lines are parted by `--`. */
  grouped: boolean;
  max: number;
  binary: 'message' | 'text' | 'skip';
  color: string;
  fileRules: NameRule[];
  dirRules: NameRule[];
  operands: string[];
}

/** A usage error or a bad pattern: stderr as given, exit 2. */
class GrepError extends Error {}

const WHOLE = { w: 'word', x: 'line' } as const;
const USAGE_ERROR = `${USAGE}\n${tryHelp('grep')}`;
const NUMBER = /^[ \t\n\v\f\r]*[+-]?\d+$/;

function parse(args: readonly string[], readPatterns: (file: string) => string): Opts {
  const opts: Opts = {
    syntax: 'G',
    syntaxGiven: false,
    patterns: null,
    ignoreCase: false,
    invert: false,
    whole: null,
    lineNumber: false,
    onlyMatching: false,
    summary: 'none',
    quiet: false,
    noMessages: false,
    names: undefined,
    recursive: false,
    dereference: false,
    before: 0,
    after: 0,
    grouped: false,
    max: Number.POSITIVE_INFINITY,
    binary: 'message',
    color: 'never',
    fileRules: [],
    dirRules: [],
    operands: [],
  };
  let count = false;
  let listing: 'matching' | 'not-matching' | null = null;
  const given: { A?: number; B?: number; C?: number } = {};
  /** `-NUM`: its digits, while they stand side by side in one word. */
  let digits = { text: '', word: -1 };
  for (const option of getopt('grep', args, OPTIONS, opts.operands)) {
    if (option.error !== undefined) throw new GrepError(option.error);
    const { name, value, word } = option;
    if (/^\d$/.test(name)) {
      digits = { text: (digits.word === word ? digits.text : '') + name, word };
      given.C = Number(digits.text);
      continue;
    }
    digits.word = -1;
    switch (name) {
      case 'E':
      case 'F':
      case 'G':
        if (opts.syntaxGiven && opts.syntax !== name) {
          throw new GrepError('grep: conflicting matchers specified');
        }
        opts.syntax = name;
        opts.syntaxGiven = true;
        break;
      case 'e':
        opts.patterns = [...(opts.patterns ?? []), ...value.split('\n')];
        break;
      case 'f': {
        const text = readPatterns(value);
        const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n');
        opts.patterns = [...(opts.patterns ?? []), ...lines];
        break;
      }
      case 'i':
      case 'y':
        opts.ignoreCase = true;
        break;
      case '--no-ignore-case':
        opts.ignoreCase = false;
        break;
      case 'v':
        opts.invert = true;
        break;
      case 'w':
      case 'x':
        // Together GNU prints an empty match too.
        if (opts.whole !== null && opts.whole !== WHOLE[name]) {
          throw new NotImplementedError('shell.grep.-w -x');
        }
        opts.whole = WHOLE[name];
        break;
      case 'n':
        opts.lineNumber = true;
        break;
      case 'o':
        opts.onlyMatching = true;
        break;
      case 'c':
        count = true;
        break;
      case 'l':
        listing = 'matching';
        break;
      case 'L':
        listing = 'not-matching';
        break;
      case 'q':
        opts.quiet = true;
        break;
      case 's':
        opts.noMessages = true;
        break;
      case 'H':
        opts.names = true;
        break;
      case 'h':
        opts.names = false;
        break;
      case 'r':
        opts.recursive = true;
        break;
      case 'R':
        opts.recursive = true;
        opts.dereference = true;
        break;
      case 'A':
      case 'B':
      case 'C':
        if (!NUMBER.test(value) || Number(value) < 0) {
          throw new GrepError(`grep: ${value}: invalid context length argument`);
        }
        given[name] = Number(value);
        break;
      case 'm':
        if (!NUMBER.test(value)) throw new GrepError('grep: invalid max count');
        opts.max = Number(value) < 0 ? Number.POSITIVE_INFINITY : Number(value);
        break;
      case 'a':
        opts.binary = 'text';
        break;
      case 'I':
        opts.binary = 'skip';
        break;
      case '--color':
        opts.color = value === '' ? 'auto' : value;
        break;
      case '--include':
      case '--exclude':
        opts.fileRules.push({ include: name === '--include', matches: fnmatch(value) });
        break;
      case '--exclude-dir':
        opts.dirRules.push({ include: false, matches: fnmatch(value.replace(/(?<=.)\/+$/, '')) });
        break;
      case '--line-buffered':
        break;
      case 'u':
        throw new GrepError(USAGE_ERROR);
      default:
        throw new NotImplementedError(`shell.grep.${name.startsWith('-') ? name : `-${name}`}`);
    }
  }
  if (!['auto', 'always', 'never'].includes(opts.color)) {
    throw new NotImplementedError(`shell.grep.--color=${opts.color}`);
  }
  opts.before = given.B ?? given.C ?? 0;
  opts.after = given.A ?? given.C ?? 0;
  opts.grouped = Object.keys(given).length > 0;
  opts.summary = listing ?? (count ? 'count' : 'none');
  if (opts.patterns === null) {
    const first = opts.operands.shift();
    if (first === undefined) throw new GrepError(USAGE_ERROR);
    opts.patterns = first.split('\n');
  }
  return opts;
}

/** Every pattern's tree. grep reports each bad one, then stops. */
function compile(opts: Opts, color: boolean, warn: (text: string) => void): RegexNode[] {
  const patterns = [...new Set(opts.patterns)];
  const inLine = color || opts.onlyMatching;
  if (opts.whole === 'word' && patterns.length > 1) {
    // GNU's search for plain texts takes other matches here than its regex search.
    const plain = opts.syntax === 'F' || patterns.every((text) => !/[\\.*[\]^$+?(){}|]/.test(text));
    if (patterns.includes('') || (inLine && plain && /[^\w\n]/.test(patterns.join('\n')))) {
      throw new NotImplementedError('shell.grep.-w', 'several patterns, one empty or with a mark');
    }
  }
  if (opts.syntax === 'F') {
    return patterns.map((text) => literalNode(text, opts.ignoreCase));
  }
  const parsed: ParsedPattern[] = [];
  const errors: string[] = [];
  for (const pattern of patterns) {
    try {
      parsed.push(parsePattern(pattern, opts.syntax === 'E', opts.ignoreCase));
    } catch (error) {
      if (!(error instanceof PatternError)) throw error;
      errors.push(`grep: ${error.message}`);
    }
  }
  if (errors.length > 0) throw new GrepError(errors.join('\n'));
  if (opts.whole !== null && parsed.some((pattern) => pattern.strayParenthesis)) {
    throw new NotImplementedError('shell.grep.stray-parenthesis', 'a `)` alone with -w or -x');
  }
  if (inLine || opts.whole === 'word' || parsed.some((pattern) => pattern.classes)) {
    const unsure = parsed.find((pattern) => pattern.unsure !== null)?.unsure;
    if (unsure)
      throw new NotImplementedError(`shell.grep.${unsure}`, 'GNU grep contradicts itself');
  }
  for (const text of parsed.flatMap(({ warnings }) => warnings)) warn(text);
  return parsed.map(({ node }) => node);
}

/** gnulib `excluded_file_name`: the last rule that matches decides; none does: the first one's opposite. */
function excluded(rules: readonly NameRule[], name: string, operand: boolean): boolean {
  if (rules.length === 0) return false;
  // An operand's rule may match from any `/` on.
  const names = [name];
  if (operand) {
    for (let i = 0; i < name.length; i++) {
      if (name[i] === '/' && name[i + 1] !== '/') names.push(name.slice(i + 1));
    }
  }
  const rule = rules.filter(({ matches }) => names.some(matches)).pop();
  return rule === undefined ? rules[0]!.include : !rule.include;
}

const STDIN = '(standard input)';
/** GREP_COLORS' defaults. */
const COLORS = { match: '01;31', name: '35', line: '32', mark: '36' } as const;

/** Prints what is asked of each file; the state the files share. */
class Report {
  readonly #opts: Opts;
  readonly #ctx: CommandContext;
  readonly #matcher: LineMatcher;
  readonly #required: readonly string[] | null;
  readonly #color: boolean;
  /** A line was printed: the next group is parted from it. */
  #printed = false;
  selected = false;

  constructor(opts: Opts, branches: readonly RegexNode[], color: boolean, ctx: CommandContext) {
    this.#opts = opts;
    this.#ctx = ctx;
    this.#matcher = lineMatcher(branches, opts.whole === 'word');
    this.#required = opts.invert ? null : requiredTexts({ kind: 'alt', items: branches });
    this.#color = color;
  }

  #paint(color: keyof typeof COLORS, text: string): string {
    return this.#color ? `\x1b[${COLORS[color]}m\x1b[K${text}\x1b[m\x1b[K` : text;
  }

  /** One file's bytes. `label` is its name in messages, `link` its path, `named` whether output has it. */
  file(bytes: Uint8Array, label: string, link: string | null, named: boolean): void {
    const { summary, quiet } = this.#opts;
    const name = link === null ? label : osc8FileLink(link, label, this.#ctx);
    const prefix = this.#paint('name', name);
    const { count, output, binary } = this.#search(bytes, named ? prefix : null);
    if (count > 0) this.selected = true;
    if (quiet) return;
    if (summary === 'count') {
      this.#ctx.stdout.write(`${named ? prefix + this.#paint('mark', ':') : ''}${count}\n`);
    } else if (summary !== 'none') {
      if (count > 0 === (summary === 'matching')) this.#ctx.stdout.write(`${prefix}\n`);
    } else if (output !== '') this.#ctx.stdout.write(encodeText(output));
    if (binary) this.#ctx.stderr.write(`grep: ${label}: binary file matches\n`);
  }

  #search(
    bytes: Uint8Array,
    prefix: string | null,
  ): { count: number; output: string; binary: boolean } {
    const { before, after, max, summary, quiet, invert, binary: mode } = this.#opts;
    const nothing = { count: 0, output: '', binary: false };
    const loose = looseText(bytes);
    if (this.#required !== null && !this.#required.some((text) => loose.includes(text))) {
      return nothing;
    }
    const listing = quiet || summary === 'matching' || summary === 'not-matching';
    if (mode !== 'text' && bytes.includes(0)) {
      if (mode === 'skip') return nothing;
      const counting = summary === 'count' && !quiet;
      const count = this.#countBinary(bytes, counting ? max : Math.min(max, 1));
      if (count === 0 || counting) return { ...nothing, count };
      if (!listing) this.#printed = true;
      // GNU says it for a list with `-m` only.
      return { count, output: '', binary: !listing || max !== Number.POSITIVE_INFINITY };
    }
    const lines = decodeText(bytes, loose).split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    /** The last line where no newline ends it: grep reads it apart from the others; else -1. */
    const open = bytes[bytes.length - 1] === 0x0a ? -1 : lines.length - 1;

    const out: string[] = [];
    let count = 0;
    let stray = false;
    let pending = 0;
    /** The line after the last printed one; `null`: none printed. */
    let next: number | null = null;
    /** Where context may begin. */
    let first = 0;
    /** Whether the line was printed: one that is not UTF-8 is not. */
    const print = (at: number, selected: boolean): boolean => {
      const text = this.#line(lines[at]!, at + 1, selected, prefix);
      if (text === null) {
        stray = true;
        return false;
      }
      out.push(text);
      next = at + 1;
      return true;
    };
    /** Trailing context up to the line `end`: the lines still owed, or those before one not UTF-8. */
    const trail = (end: number): void => {
      if (pending === 0) return;
      const from = next ?? first;
      next = from;
      const owed = lines.slice(from, Math.min(from + pending, end));
      const all = owed.every((_, i) => print(from + i, false));
      pending = all ? pending - owed.length : 0;
    };
    /**
     * Before the open line: grep keeps the leading context of it, and forgets that anything was
     * printed unless that ends where this context begins.
     */
    const readOpen = (): void => {
      trail(open);
      first = Math.max(next ?? first, open - before);
      if (first !== next) next = null;
    };
    let last = -1;
    let i = 0;
    for (; i < lines.length && count < max; i++) {
      if (i === open) readOpen();
      if (this.#matcher.test(lines[i]!) === invert) continue;
      count++;
      if (listing) return { ...nothing, count };
      if (summary === 'count') continue;
      // Under `-v` adjoining lines are one group; else each line is its own.
      if (!invert || last !== i - 1 || i === 0 || i === open) {
        trail(i);
        const start = Math.max(next ?? first, i - before);
        if (this.#opts.grouped && this.#printed && start !== next) {
          out.push(`${this.#paint('mark', '--')}\n`);
        }
        for (let at = start; at < i; at++) print(at, false);
      }
      print(i, true);
      this.#printed = true;
      pending = after;
      last = i;
    }
    if (i <= open) readOpen();
    trail(lines.length);
    return { count, output: out.join(''), binary: stray && mode === 'message' };
  }

  /**
   * The selected lines of a file with a NUL, `limit` at most. A NUL ends a line too, and none is
   * printed, so they are read one by one: the text of a large file is many times its size.
   */
  #countBinary(bytes: Uint8Array, limit: number): number {
    const empty = this.#matcher.test('');
    let count = 0;
    for (let from = 0, end = 0; from < bytes.length && count < limit; from = ++end) {
      while (end < bytes.length && bytes[end] !== 0 && bytes[end] !== 0x0a) end++;
      const found =
        end === from ? empty : this.#matcher.test(decodeText(bytes.subarray(from, end)));
      if (found !== this.#opts.invert) count++;
    }
    return count;
  }

  /** What one line prints; `null`: it has a byte that is not UTF-8. */
  #line(line: string, number: number, selected: boolean, prefix: string | null): string | null {
    const { onlyMatching, invert, lineNumber, binary } = this.#opts;
    const head = (mark: string): string => {
      const parted = this.#paint('mark', mark);
      const name = prefix === null ? '' : prefix + parted;
      return lineNumber ? name + this.#paint('line', String(number)) + parted : name;
    };
    const refused = (text: string): boolean => binary !== 'text' && hasStrayByte(text);
    if (!onlyMatching && refused(line)) return null;
    const pieces: string[] = onlyMatching ? [] : [head(selected ? ':' : '-')];
    let from = 0;
    // The lines with matches in them: the selected ones, under `-v` the context.
    if (selected !== invert && (onlyMatching || this.#color)) {
      for (let at = 0; at <= line.length; ) {
        const found = this.#matcher.find(line, at);
        if (found === null) break;
        const [start, end] = found;
        if (start === end) {
          at = end + (end < line.length && line.codePointAt(end)! > 0xffff ? 2 : 1);
          continue;
        }
        const match = line.slice(start, end);
        if (onlyMatching) {
          if (refused(match)) return null;
          pieces.push(`${head(invert ? '-' : ':')}${this.#paint('match', match)}\n`);
        } else pieces.push(line.slice(from, start), this.#paint('match', match));
        from = end;
        at = end;
      }
    }
    if (!onlyMatching) pieces.push(line.slice(from), '\n');
    return pieces.join('');
  }
}

export const grep: ShellCommand = async (args, ctx) => {
  const fs = commandFileSystem(ctx);
  let stdinRead = false; // a second `-` is at its end
  const say = (text: string): void => ctx.stderr.write(`${text}\n`);
  let opts: Opts;
  let report: Report;
  try {
    opts = parse(args, (file) => {
      if (file === '-') throw new NotImplementedError('shell.grep.-f', 'patterns from stdin');
      try {
        const text = decodeText(fs.readFileBytesSync(readPath(ctx.cwd, file)));
        if (!hasStrayByte(text)) return text;
        throw new NotImplementedError('shell.grep.-f', `${file} is not UTF-8`);
      } catch (e) {
        if (!(e instanceof VfsError)) throw e;
        throw new GrepError(`grep: ${file}: ${strerror(e)}`);
      }
    });
    // Nothing can be selected: GNU grep looks at neither the pattern nor the files.
    const patterns = opts.patterns!;
    const never =
      opts.max === 0 ||
      (patterns.length === 0
        ? !opts.invert
        : opts.invert && !opts.whole && patterns.every((text) => text === ''));
    if (never && (opts.quiet || opts.summary !== 'not-matching')) return 1;
    const { TERM, GREP_COLORS, GREP_COLOR } = ctx.env;
    const color =
      opts.color === 'always' ||
      (opts.color === 'auto' && ctx.isTTY === true && TERM !== undefined && TERM !== 'dumb');
    if (color && (GREP_COLORS || GREP_COLOR)) {
      throw new NotImplementedError('shell.grep.GREP_COLORS', 'only the default colours');
    }
    const warnings: string[] = [];
    let branches = compile(opts, color, (text) => warnings.push(`grep: ${text}`));
    if (opts.whole === 'line') {
      const [start, end] = (['line-start', 'line-end'] as const).map(
        (what): RegexNode => ({ kind: 'assert', what }),
      );
      branches = branches.map((node) => ({
        kind: 'cat',
        items: [start!, ...(node.kind === 'cat' ? node.items : [node]), end!],
      }));
    }
    report = new Report(opts, branches, color, ctx);
    warnings.forEach(say);
  } catch (error) {
    if (error instanceof RangeError) {
      throw new NotImplementedError('shell.grep.pattern-size', 'the pattern is nested too deep');
    }
    if (!(error instanceof GrepError)) throw error;
    say(error.message);
    return 2;
  }
  let failed = false;
  const fail = (name: string, e: unknown): void => {
    if (!(e instanceof VfsError)) throw e;
    if (!opts.noMessages) say(`grep: ${name}: ${strerror(e)}`);
    failed = true;
  };
  const done = (): boolean => opts.quiet && report.selected;

  const operands = opts.operands.length > 0 ? opts.operands : opts.recursive ? ['.'] : ['-'];
  for (const operand of operands) {
    if (done()) break;
    const named = opts.names ?? operands.length > 1;
    if (operand === '-') {
      if (!ctx.stdin) {
        say('grep: no input files (stdin mode not supported)');
        return 2;
      }
      report.file(stdinRead ? new Uint8Array() : await readAllStdin(ctx), STDIN, null, named);
      stdinRead = true;
      continue;
    }
    try {
      const path = readPath(ctx.cwd, operand);
      const { isDirectory } = fs.statSync(path);
      const implied = opts.operands.length === 0;
      if (!implied && excluded(isDirectory ? opts.dirRules : opts.fileRules, operand, true)) {
        continue;
      }
      if (isDirectory && !opts.recursive) {
        if (!opts.noMessages) say(`grep: ${operand}: Is a directory`);
        failed = true;
        report.file(new Uint8Array(), operand, path, named);
        continue;
      }
      if (!isDirectory) {
        report.file(fs.readFileBytesSync(path), operand, path, named);
        continue;
      }
      const root = resolve(ctx.cwd, operand);
      const shown = implied ? '' : `${operand.replace(/\/+$/, '')}/`;
      const enter = (name: string): boolean => !excluded(opts.dirRules, name, false);
      for (const entry of walk(root, { follow: opts.dereference, enter }, fs)) {
        if (done()) break;
        const name = shown + entry.path.slice(root === '/' ? 1 : root.length + 1);
        if (entry.loop) {
          if (!opts.noMessages) say(`grep: ${name}: warning: recursive directory loop`);
          continue;
        }
        // A link in the tree is read under `-R` only.
        if (entry.isSymbolicLink && !opts.dereference) continue;
        if (excluded(opts.fileRules, entry.name, false)) continue;
        try {
          report.file(fs.readFileBytesSync(entry.path), name, entry.path, opts.names ?? true);
        } catch (e) {
          fail(name, e);
        }
      }
    } catch (e) {
      fail(operand, e);
    }
  }
  if (failed && !done()) return 2;
  return report.selected ? 0 : 1;
};
