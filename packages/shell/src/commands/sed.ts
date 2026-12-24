/**
 * GNU sed 4.9's `s` command: `sed [-n] [-E] [-s] [-e] 's/RE/text/flags' [file…]`, several joined by
 * `;`, a newline or `-e`. Every other command, an address, a group's text (`\1`) and case
 * conversion are refused by name.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError } from '@riftydev/vfs/internal';
import type { CommandContext, ShellCommand } from '../types.ts';
import { decodeText, encodeText } from './_line-text.ts';
import { PatternError, parsePattern } from './_posix-regex.ts';
import { type LineMatcher, lineMatcher } from './_regex-match.ts';
import { commandFileSystem, isWalkErrno, readAllStdin, readPath, strerror } from './_shared.ts';

interface Substitution {
  readonly matcher: LineMatcher;
  /** What stands for a match: texts, and `null` for the match itself. */
  readonly by: readonly (string | null)[];
  /** The first match replaced, counted from 1; `all`: those after it too. */
  readonly nth: number;
  readonly all: boolean;
  readonly print: boolean;
}

/** sed's own diagnostic, and its status. */
class SedError extends Error {
  constructor(
    message: string,
    readonly status = 1,
  ) {
    super(message);
  }
}

const gap = (feature: string, what: string): never => {
  throw new NotImplementedError(`shell.sed.${feature}`, what);
};
const CHARS: Readonly<Record<string, string>> = {
  ...{ a: '\x07', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v' },
};
/** `[…]`, a `]` first in it a member, `[:name:]` whole. */
const BRACKET = /^\[\^?\]?(?:\[([:.=]).*?\1\]|[^\]\n])*\]/su;
const SPECIAL = { basic: '.*[]^$\\', extended: '.*[]^$\\+?(){}|' };

/** Reads the `number`th script. */
class Script {
  private i = 0;
  constructor(
    private readonly text: string,
    private readonly number: number,
    private readonly extended: boolean,
  ) {}

  private fail(message: string, at = this.i): never {
    throw new SedError(`-e expression #${this.number}, char ${at}: ${message}`);
  }

  read(): Substitution[] {
    const out: Substitution[] = [];
    for (;;) {
      while (/[\s;]/u.test(this.text[this.i] ?? '')) this.i++;
      if (this.text[this.i] === '#' && !(this.i === 0 && this.text.startsWith('#n'))) {
        while (this.i < this.text.length && this.text[this.i] !== '\n') this.i++;
        continue;
      }
      if (this.i >= this.text.length) return out;
      if (this.text[this.i] !== 's') gap('command', `only s/…/…/ is supported: ${this.text}`);
      this.i++;
      out.push(this.substitution());
    }
  }

  private substitution(): Substitution {
    const delimiter = this.text[this.i++];
    if (delimiter === undefined || delimiter === '\n') return this.unterminated();
    if (delimiter === '\\') gap('delimiter', this.text);
    if (delimiter > '\x7f') this.fail('delimiter character is not a single-byte character');
    const pattern = this.pattern(delimiter);
    const by = this.replacement(delimiter);
    let nth: number | undefined;
    let [all, print, ignoreCase] = [false, false, false];
    for (;;) {
      const flag = this.text[this.i++];
      if (flag === undefined || flag === ';' || flag === '\n') break;
      if (flag === '#') {
        this.i--;
        break;
      }
      if (/\s/u.test(flag)) continue;
      if (flag === 'g') {
        if (all) this.fail("multiple `g' options to `s' command");
        all = true;
      } else if (flag === 'p') {
        if (print) this.fail("multiple `p' options to `s' command");
        print = true;
      } else if (flag === 'i' || flag === 'I') ignoreCase = true;
      else if (/\d/u.test(flag)) {
        if (nth !== undefined) this.fail("multiple number options to `s' command");
        let digits = flag;
        while (/\d/u.test(this.text[this.i] ?? '')) digits += this.text[this.i++];
        nth = Number(digits);
        if (nth === 0) this.fail("number option to `s' command may not be zero");
      } else if (/[mMew]/u.test(flag)) gap(`s-${flag}`, this.text);
      else if (flag === '}') this.fail("unexpected `}'");
      else this.fail("unknown option to `s'");
    }
    if (pattern === '') gap('empty-pattern', `the last pattern used: ${this.text}`);
    try {
      const { node } = parsePattern(pattern, this.extended, ignoreCase);
      return { matcher: lineMatcher([node]), by, nth: nth ?? 1, all, print };
    } catch (error) {
      if (error instanceof PatternError) this.fail(error.message, this.text.length);
      if (!(error instanceof NotImplementedError)) throw error;
      return gap(error.feature.replace(/^shell\.grep\./u, ''), this.text);
    }
  }

  private unterminated(): never {
    return this.fail("unterminated `s' command", this.text.length);
  }

  /** The text up to the delimiter; the escaped delimiter in it is that character. */
  private pattern(delimiter: string): string {
    let out = '';
    let open = 0;
    for (;;) {
      const bracket = BRACKET.exec(this.text.slice(this.i))?.[0];
      if (bracket !== undefined && delimiter !== '[') {
        if (/\\(?:c.|d\d|o[0-7]|x[\da-f])/iu.test(bracket)) gap('character-escape', this.text);
        out += bracket.replace(/\\([afnrtv])/gu, (_, letter: string) => CHARS[letter]!);
        this.i += bracket.length;
        continue;
      }
      const c = this.text[this.i++];
      if (c === undefined || c === '\n') return this.unterminated();
      if (c === delimiter) {
        if (this.extended && open < 0)
          this.fail('Unmatched ) or \\)', this.text.indexOf('\n', this.i) + 1 || this.text.length);
        return out;
      }
      if (c === '[' && delimiter !== '[') return this.unterminated();
      if (c !== '\\') {
        if (c === '(') open++;
        if (c === ')' && open >= 0) open--;
        out += c;
        continue;
      }
      const next = this.text[this.i++];
      if (next === undefined) return this.unterminated();
      if (next === delimiter)
        out += SPECIAL[this.extended ? 'extended' : 'basic'].includes(next) ? `\\${next}` : next;
      else if (/[cdox]/u.test(next)) gap('character-escape', this.text);
      else out += CHARS[next] ?? `\\${next}`;
    }
  }

  private replacement(delimiter: string): (string | null)[] {
    const out: (string | null)[] = [];
    const text = (more: string): void => {
      const last = out.at(-1);
      if (typeof last === 'string') out[out.length - 1] = last + more;
      else out.push(more);
    };
    for (;;) {
      const c = this.text[this.i++];
      if (c === undefined) return this.unterminated();
      if (c === '\n') return this.fail("unterminated `s' command", this.i - 1);
      if (c === delimiter) return out;
      if (c === '&') out.push(null);
      else if (c !== '\\') text(c);
      else {
        const next = this.text[this.i++];
        if (next === undefined) return this.unterminated();
        if (next === delimiter || next === '&') text(next);
        else if (next === '0') out.push(null);
        else if (/[1-9]/u.test(next)) gap('back-reference', this.text);
        else if (/[LUElu]/u.test(next)) gap('case-conversion', this.text);
        else if (/[cdox]/u.test(next)) gap('character-escape', this.text);
        else text(CHARS[next] ?? next);
      }
    }
  }
}

function substitute(line: string, { matcher, by, nth, all }: Substitution): string | undefined {
  let out = '';
  let from = 0;
  let before = -1;
  let count = 0;
  let changed = false;
  for (let at = 0; ; ) {
    const found = at <= line.length ? matcher.find(line, at) : null;
    if (found === null) break;
    const [start, end] = found;
    // An empty match right after a match is none.
    if (start !== end || start !== before) {
      count++;
      out += line.slice(from, start);
      const match = line.slice(start, end);
      if (count >= nth) {
        changed = true;
        out += by.map((part) => part ?? match).join('');
      } else out += match;
      from = before = end;
      if (changed && !all) break;
    }
    at = end;
    if (start !== end) continue;
    const width = line.codePointAt(end)! > 0xffff ? 2 : 1;
    out += line.slice(from, end + width);
    from = at = Math.min(end + width, line.length + 1);
  }
  return changed ? out + line.slice(from) : undefined;
}

function parseArgs(args: readonly string[]) {
  const scripts: string[] = [];
  const operands: string[] = [];
  let [quiet, extended, ended] = [false, false, false];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (ended || arg === '-' || !arg.startsWith('-')) operands.push(arg);
    else if (arg === '--') ended = true;
    else if (arg === '--quiet' || arg === '--silent') quiet = true;
    else if (arg === '--regexp-extended') extended = true;
    else if (arg.startsWith('--expression=')) scripts.push(arg.slice('--expression='.length));
    else if (arg.startsWith('--')) gap(arg, `option ${arg}`);
    else {
      for (let at = 1; at < arg.length; at++) {
        const letter = arg[at]!;
        if (letter === 'n') quiet = true;
        else if (letter === 'E' || letter === 'r') extended = true;
        else if (letter === 'e') {
          const script = at + 1 < arg.length ? arg.slice(at + 1) : args[++i];
          if (script === undefined) gap('usage', "option requires an argument -- 'e'");
          scripts.push(script!);
          break;
        } else if (letter !== 's' && letter !== 'u') gap(`-${letter}`, `option -${letter}`);
      }
    }
  }
  if (scripts.length === 0) scripts.push(operands.shift() ?? gap('usage', 'sed without a script'));
  return { scripts, files: operands, quiet, extended };
}

export const sed: ShellCommand = async (args, ctx) => {
  const { scripts, files, quiet, extended } = parseArgs(args);
  try {
    const steps = scripts.flatMap((text, i) => new Script(text, i + 1, extended).read());
    return await edit(steps, files.length > 0 ? files : ['-'], quiet, ctx);
  } catch (error) {
    if (!(error instanceof SedError)) throw error;
    ctx.stderr.write(`sed: ${error.message}\n`);
    return error.status;
  }
};

async function edit(
  steps: readonly Substitution[],
  files: readonly string[],
  quiet: boolean,
  ctx: CommandContext,
): Promise<number> {
  const fs = commandFileSystem(ctx);
  let status = 0;
  // The last line's missing newline is written once a line follows it.
  let owed = '';
  const print = (line: string, end: string): void => {
    ctx.stdout.write(encodeText(`${owed}${line}${end}`));
    owed = end === '' ? '\n' : '';
  };
  for (const file of files) {
    let bytes: Uint8Array;
    try {
      bytes =
        file === '-' ? await readAllStdin(ctx) : fs.readFileBytesSync(readPath(ctx.cwd, file));
    } catch (error) {
      if (error instanceof VfsError && error.code === 'EISDIR')
        throw new SedError(`read error on ${file}: ${strerror(error)}`, 4);
      if (!isWalkErrno(error)) throw error;
      ctx.stderr.write(`sed: can't read ${file}: ${strerror(error)}\n`);
      status = 2;
      continue;
    }
    const lines = decodeText(bytes).split('\n');
    const last = lines.pop()!;
    const one = (read: string, end: string): void => {
      let line = read;
      for (const step of steps) {
        const changed = substitute(line, step);
        if (changed === undefined) continue;
        line = changed;
        if (step.print) print(line, end);
      }
      if (!quiet) print(line, end);
    };
    for (const line of lines) one(line, '\n');
    if (last !== '') one(last, '');
  }
  return status;
}
