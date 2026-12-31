/** GNU sed 4.9: one pattern space per input line, with independent ranges per command. */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import { VfsError, askedPath } from '@riftydev/vfs/internal';
import type { LineReader } from '../fds.ts';
import type { CommandContext, StdinReader } from '../types.ts';
import type { LineMatcher } from './_regex-match.ts';
import type { SedParts } from './sed.ts';

// A null matcher reuses the last regular expression evaluated, even from another command.
type Address = number | '$' | LineMatcher | null;
interface Step {
  first: Address | undefined;
  last: Address | undefined;
  negate: boolean;
  range: 'initial' | 'open' | 'closed';
  /** A number is q's exit status. */
  action: 'p' | 'd' | number | Substitution;
}

interface Substitution {
  readonly matcher: LineMatcher | null;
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
const BRACKET = /^\[(?:\^?\]|(?!\^?\]))(?:\[([:.=]).*?\1\]|[^\]\n])*\]/su;

/** Reads the `number`th script. */
class Script {
  private i = 0;
  constructor(
    private readonly text: string,
    private readonly number: number,
    private readonly extended: boolean,
    private readonly parts: SedParts,
  ) {}

  private fail(message: string, at = this.i): never {
    const position = new TextEncoder().encode(this.text.slice(0, at)).length;
    throw new SedError(`-e expression #${this.number}, char ${position}: ${message}`);
  }

  private blanks(): void {
    while (/[ \t]/u.test(this.text[this.i] ?? '')) this.i++;
  }

  private digits(): string | undefined {
    const start = this.i;
    while (/\d/u.test(this.text[this.i] ?? '')) this.i++;
    return start === this.i ? undefined : this.text.slice(start, this.i);
  }

  private address(): Address | undefined {
    this.blanks();
    const c = this.text[this.i];
    if (c === '$') {
      this.i++;
      return '$';
    }
    if (c === '/' || c === '\\') {
      this.i++;
      const delimiter = c === '/' ? '/' : this.text[this.i++];
      if (!delimiter || delimiter === '\n') this.fail('unterminated address regex');
      if (delimiter > '\x7f') this.fail('delimiter character is not a single-byte character');
      const pattern = this.pattern(delimiter, true);
      let ignoreCase = false;
      for (;;) {
        this.blanks();
        if (this.text[this.i] === 'M') gap('address-M', this.text);
        if (this.text[this.i] !== 'I') break;
        this.i++;
        ignoreCase = true;
      }
      return this.compile(pattern, ignoreCase);
    }
    if (c === '+' || c === '~') gap('address', this.text);
    const n = this.digits();
    this.blanks();
    if (this.text[this.i] === '~') gap('address', this.text);
    return n === undefined ? undefined : Number(n);
  }

  read(): Step[] {
    const out: Step[] = [];
    for (;;) {
      while (/[\s;]/u.test(this.text[this.i] ?? '')) this.i++;
      if (this.i >= this.text.length) return out;
      const first = this.address();
      this.blanks();
      let last: Address | undefined;
      if (first !== undefined && this.text[this.i] === ',') {
        this.i++;
        last = this.address();
        if (last === undefined) this.fail("unexpected `,'", this.i + 1);
        this.blanks();
      }
      const negate = this.text[this.i] === '!';
      if (negate) {
        this.i++;
        this.blanks();
      }
      const cmd = this.text[this.i++];
      if (cmd === '!') this.fail("multiple `!'s");
      if (first === 0 && typeof last !== 'object') this.fail('invalid usage of line address 0');
      if (cmd === undefined) this.fail('missing command');
      if (cmd === '#') {
        if (first !== undefined) this.fail("comments don't accept any addresses");
        while (this.i < this.text.length && this.text[this.i] !== '\n') this.i++;
        continue;
      }
      const selection = { first, last, negate, range: first === 0 ? 'open' : 'initial' } as const;
      if (cmd === 's') {
        out.push({ ...selection, action: this.substitution() });
        continue;
      }
      if (cmd === 'q') {
        if (last !== undefined) this.fail('command only uses one address');
        this.blanks();
        // The shell sees the low byte.
        out.push({ ...selection, action: Number(BigInt(this.digits() ?? 0) & 255n) });
      } else if (cmd === 'p' || cmd === 'd') out.push({ ...selection, action: cmd });
      else if (cmd === '}') this.fail("unexpected `}'");
      else if ('{:=abcDeFgGhHilLnNPQrRtTvwWxyz'.includes(cmd)) gap('command', this.text);
      else this.fail(`unknown command: \`${cmd}'`);
      this.blanks();
      if (this.text[this.i] === '}') this.fail("unexpected `}'", this.i + 1);
      if (this.i < this.text.length && !';\n#'.includes(this.text[this.i]!))
        this.fail('extra characters after command', this.i + 1);
    }
  }

  private compile(pattern: string, ignoreCase: boolean): LineMatcher | null {
    if (pattern === '') {
      if (ignoreCase) this.fail('cannot specify modifiers on empty regexp');
      return null;
    }
    this.strict(pattern);
    const { parsePattern, PatternError, lineMatcher } = this.parts;
    try {
      const { node } = parsePattern(pattern, this.extended, ignoreCase);
      return lineMatcher([node]);
    } catch (error) {
      if (error instanceof PatternError) {
        if (error.message.startsWith('character class syntax'))
          throw new SedError(error.message, 4);
        this.fail(error.message);
      }
      if (!(error instanceof NotImplementedError)) throw error;
      return gap(error.feature.replace(/^shell\.grep\./u, ''), this.text);
    }
  }

  /** Refuses what grep's syntax takes and sed's does not: a repeat of nothing, a stray `)`, a lone `{`. */
  private strict(pattern: string): void {
    const { extended } = this;
    let before: 'start' | 'caret' | 'repeat' | 'atom' = 'start';
    let depth = 0;
    for (let at = 0; at < pattern.length; ) {
      const rest = pattern.slice(at);
      const token = BRACKET.exec(rest)?.[0] ?? /^\\?./su.exec(rest)![0];
      at += token.length;
      const op = extended ? token : /^(?:[*^]|\\[(){|+?])$/u.test(token) ? token.slice(-1) : '';
      const atStart: boolean = before === 'start' || before === 'caret';
      if (/^[*+?{]$/u.test(op)) {
        // A basic `*`, `\+`, `\?` at the start is a character; `*` and `\{` take no repeat.
        if (extended ? atStart : op === '{' ? before !== 'atom' : op === '*' && before === 'repeat')
          this.fail('Invalid preceding regular expression');
        if (extended && op === '{' && !/^\{(?:\d+(?:,\d*)?|,\d*)\}/u.test(rest))
          this.fail(rest.includes('}') ? 'Invalid content of \\{\\}' : 'Unmatched \\{');
        if (!extended && op === '{') at += /^[\d,]*\\\}/u.exec(pattern.slice(at))?.[0].length ?? 0;
        before = atStart ? 'atom' : 'repeat';
        continue;
      }
      if (op === '(') depth++;
      if (op === ')' && --depth < 0) this.fail('Unmatched ) or \\)');
      if (op === '^' && (extended || before === 'start')) before = 'caret';
      else before = /^(?:[(|$]|\\[<>bB])$/u.test(op) ? 'start' : 'atom';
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
        this.i--;
        nth = Number(this.digits());
        if (nth === 0) this.fail("number option to `s' command may not be zero");
      } else if (/[mMew]/u.test(flag)) gap(`s-${flag}`, this.text);
      else if (flag === '}') this.fail("unexpected `}'");
      else this.fail("unknown option to `s'");
    }
    return { matcher: this.compile(pattern, ignoreCase), by, nth: nth ?? 1, all, print };
  }

  private unterminated(): never {
    return this.fail("unterminated `s' command", this.text.length);
  }

  /** The text up to the delimiter; an escaped one in it is that character bare, special or not. */
  private pattern(delimiter: string, address = false): string {
    const unterminated = (): never => {
      if (!address) return this.unterminated();
      const newline = this.text.indexOf('\n', this.i - 1);
      return this.fail('unterminated address regex', newline < 0 ? this.text.length : newline);
    };
    let out = '';
    for (;;) {
      const bracket = BRACKET.exec(this.text.slice(this.i))?.[0];
      if (bracket !== undefined && delimiter !== '[') {
        if (/\\(?:c.|d\d|o[0-7]|x[\da-f])/iu.test(bracket)) gap('character-escape', this.text);
        out += bracket.replace(/\\([afnrtv])/gu, (_, letter: string) => CHARS[letter]!);
        this.i += bracket.length;
        continue;
      }
      let c = this.text[this.i++];
      if (c === undefined || c === '\n') return unterminated();
      if (c === delimiter) return out;
      if (c === '[' && delimiter !== '[') return unterminated();
      if (c === '\\') {
        c = this.text[this.i++];
        if (c === undefined) return unterminated();
        if (c !== delimiter) {
          if (/[cdox]/u.test(c)) gap('character-escape', this.text);
          out += CHARS[c] ?? `\\${c}`;
          continue;
        }
      }
      out += c;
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

function substitute(
  line: string,
  matcher: LineMatcher,
  { by, nth, all }: Substitution,
): string | undefined {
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
  let separate = false;
  let suffix: string | undefined;
  let [quiet, extended, ended] = [false, false, false];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (ended || arg === '-' || !arg.startsWith('-')) operands.push(arg);
    else if (arg === '--') ended = true;
    else if (arg === '--in-place' || arg.startsWith('--in-place='))
      suffix = arg.slice('--in-place='.length);
    else if (arg === '--separate') separate = true;
    else if (arg === '--expression') scripts.push(args[++i] ?? gap('usage', 'missing expression'));
    else if (arg === '--quiet' || arg === '--silent') quiet = true;
    else if (arg === '--regexp-extended') extended = true;
    else if (arg.startsWith('--expression=')) scripts.push(arg.slice('--expression='.length));
    else if (arg.startsWith('--')) gap(arg, `option ${arg}`);
    else {
      for (let at = 1; at < arg.length; at++) {
        const letter = arg[at]!;
        if (letter === 'n') quiet = true;
        else if (letter === 's') separate = true;
        else if (letter === 'E' || letter === 'r') extended = true;
        else if (letter === 'i') {
          suffix = arg.slice(at + 1);
          break;
        } else if (letter === 'e') {
          const script = at + 1 < arg.length ? arg.slice(at + 1) : args[++i];
          if (script === undefined) gap('usage', "option requires an argument -- 'e'");
          scripts.push(script!);
          break;
        } else if (letter !== 'u') gap(`-${letter}`, `option -${letter}`);
      }
    }
  }
  if (scripts.length === 0) scripts.push(operands.shift() ?? gap('usage', 'sed without a script'));
  return {
    scripts,
    files: operands.length || suffix !== undefined ? operands : ['-'],
    suffix,
    quiet: quiet || scripts[0]!.startsWith('#n'),
    extended,
    separate: separate || suffix !== undefined,
  };
}

/** Only `$` peeks across operands. In particular `1q` needs neither EOF on stdin nor the next file. */
class Input {
  status = 0;
  file = -1;
  private stdin = false;
  private pending?: {
    name: string;
    path: string;
    mode: number;
    buffer: ReturnType<SedParts['pipe']>;
  };
  private bytes: Uint8Array = new Uint8Array();
  private at = 0;

  constructor(
    private readonly files: readonly string[],
    private readonly ctx: CommandContext,
    private readonly parts: SedParts,
    private readonly suffix: string | undefined,
  ) {}

  get output() {
    return this.pending?.buffer.output.writer ?? this.ctx.stdout;
  }

  /** Only after a complete edit: create a sibling, move the original to its backup, then replace. */
  async finish(): Promise<void> {
    if (!this.pending || this.suffix === undefined) return;
    const { name, path, mode, buffer } = this.pending;
    this.pending = undefined;
    const { ctx, parts, suffix } = this;
    const fs = parts.commandFileSystem(ctx);
    const tmp = askedPath(
      `${path.slice(0, path.lastIndexOf('/') + 1)}sed${crypto.randomUUID()}`,
      ctx.cwd,
    );
    const backupName = suffix.includes('*') ? suffix.replaceAll('*', () => name) : name + suffix;
    let operation = 'cannot rename';
    try {
      const backup = backupName === name ? undefined : askedPath(backupName, ctx.cwd);
      const target = backup && fs.walkedEntry(backup);
      const rename = { kind: 'rename', sourcePath: tmp.entry, targetPath: path } as const;
      const intents = [{ kind: 'write' as const, path: tmp.entry }, rename];
      if (target) intents.splice(1, 0, { kind: 'rename', sourcePath: path, targetPath: target });
      await parts.guardOperands(ctx.mutationGuard, intents, () => {
        ctx.signal?.throwIfAborted();
        const bytes = buffer.bytes();
        // Linux clears setuid and executable setgid on a nonempty write.
        const permissions = bytes.length ? mode & ~(mode & 0o010 ? 0o6000 : 0o4000) : mode;
        operation = "couldn't write temporary file for";
        fs.create(tmp, (p) => fs.writeFileSync(p, bytes, permissions), true);
        let moved = false;
        try {
          operation = 'cannot rename';
          if (target && backup) {
            if (backup.slashed) throw new VfsError('ENOTDIR', backup.entry);
            fs.renameSync(path, target);
            moved = true;
          }
          fs.renameSync(tmp.entry, path);
        } catch (error) {
          if (moved && target) fs.renameSync(target, path);
          fs.rmSync(tmp.entry, {});
          throw error;
        }
      });
    } catch (error) {
      if (!(error instanceof VfsError)) throw error;
      throw new SedError(`${operation} ${name}: ${parts.strerror(error)}`, 4);
    }
  }

  async more(across: boolean, peek = false): Promise<boolean> {
    const { commandFileSystem, isWalkErrno, readPath, strerror } = this.parts;
    while (this.at === this.bytes.length) {
      if (this.stdin) {
        const chunk = await this.ctx.stdin?.read();
        if (chunk) {
          this.bytes = chunk;
          this.at = 0;
          continue;
        }
        this.stdin = false;
      }
      if (!across) return false;
      if (this.pending) await this.finish();
      if (this.file + 1 >= this.files.length) return false;
      const file = this.files[++this.file]!;
      if (file === '-' && this.suffix === undefined) {
        this.stdin = true;
        continue;
      }
      try {
        const fs = commandFileSystem(this.ctx);
        const path = readPath(this.ctx.cwd, file);
        const bytes = fs.readFileBytesSync(path);
        if (this.suffix !== undefined) {
          const mode = fs.statSync(path).mode ?? 0o644;
          // Guard the physical parent, replacing the last name even when it is a link.
          this.pending = {
            name: file,
            path: fs.canonical(path, false),
            mode,
            buffer: this.parts.pipe(),
          };
        }
        this.bytes = bytes;
        this.at = 0;
      } catch (error) {
        if (error instanceof VfsError && error.code === 'EISDIR') {
          if (this.suffix !== undefined)
            throw new SedError(`couldn't edit ${file}: not a regular file`, 4);
          // GNU treats a directory encountered by `$`'s lookahead as empty.
          if (peek) continue;
          throw new SedError(`read error on ${file}: ${strerror(error)}`, 4);
        }
        if (!isWalkErrno(error)) throw error;
        this.ctx.stderr.write(`sed: can't read ${file}: ${strerror(error)}\n`);
        this.status = 2;
      }
    }
    return true;
  }

  /** The rest of a redirected file is the next command's. */
  close(): void {
    const stdin: (StdinReader & Partial<LineReader>) | undefined = this.ctx.stdin;
    if (this.stdin) stdin?.giveBack?.(this.bytes.subarray(this.at));
  }

  async line() {
    // Decode only whole lines: a pipe may split a UTF-8 character across reads.
    const pieces: Uint8Array[] = [];
    let length = 0;
    let lf: number;
    do {
      lf = this.bytes.indexOf(10, this.at);
      const part = this.bytes.subarray(this.at, lf < 0 ? this.bytes.length : lf);
      this.at += part.length + Number(lf >= 0);
      pieces.push(part);
      length += part.length;
    } while (lf < 0 && (await this.more(false)));
    let bytes = pieces[0]!;
    if (pieces.length > 1) {
      bytes = new Uint8Array(length);
      let offset = 0;
      for (const part of pieces) {
        bytes.set(part, offset);
        offset += part.length;
      }
    }
    return { text: this.parts.decodeText(bytes), end: lf < 0 ? '' : '\n' };
  }
}

async function edit(
  steps: readonly Step[],
  { quiet, separate, scripts, suffix }: ReturnType<typeof parseArgs>,
  input: Input,
  parts: SedParts,
): Promise<number> {
  let previous: LineMatcher | undefined;
  const use = (matcher: LineMatcher | null): LineMatcher => {
    if (matcher) previous = matcher;
    if (!previous)
      throw new SedError(
        `-e expression #${scripts.length}, char 0: no previous regular expression`,
      );
    return previous;
  };

  let number = 0;
  let line = '';
  const matches = async (address: Address) => {
    if (address === '$') return !(await input.more(!separate, true));
    return typeof address === 'number' ? number === address : use(address).test(line);
  };
  const selected = async (step: Step) => {
    const { first, last } = step;
    if (first === undefined) return true;
    if (last === undefined) return matches(first);
    const opening = step.range !== 'open';
    if (opening) {
      if (typeof first === 'number') {
        // A previous d may have skipped the exact starting line.
        if (step.range === 'closed' || number < first) return false;
      } else if (!(await matches(first))) return false;
      step.range = 'open';
      // A regex end is first tested on the NEXT line.
      if (typeof last === 'object') return true;
    }
    if (typeof last === 'number') {
      if (number >= last) step.range = 'closed';
      // A range always includes its start, even for 3,1 or /x/,1.
      return number <= last || (opening && (typeof first !== 'number' || number === first));
    }
    if (await matches(last)) step.range = 'closed';
    return true;
  };

  let owed = '';
  let file = -1;
  cycle: while (await input.more(true)) {
    if (separate && file !== input.file) {
      file = input.file;
      if (suffix !== undefined) owed = '';
      number = 0;
      for (const step of steps) step.range = step.first === 0 ? 'open' : 'initial';
    }
    number++;
    const { text, end } = await input.line();
    line = text;
    const print = (): void => {
      input.output.write(parts.encodeText(owed + line + end));
      owed = end === '' ? '\n' : '';
    };
    for (const step of steps) {
      if ((await selected(step)) === step.negate) continue;
      const { action } = step;
      if (action === 'd') continue cycle;
      if (action === 'p') print();
      else if (typeof action === 'number') {
        if (!quiet) print();
        if (owed) input.output.write(owed);
        await input.finish();
        return input.status || action;
      } else {
        const changed = substitute(line, use(action.matcher), action);
        if (changed === undefined) continue;
        line = changed;
        if (action.print) print();
      }
    }
    if (!quiet) print();
  }
  return input.status;
}

export async function sed(
  args: readonly string[],
  ctx: CommandContext,
  parts: SedParts,
): Promise<number> {
  const options = parseArgs(args);
  const input = new Input(options.files, ctx, parts, options.suffix);
  try {
    const steps = options.scripts.flatMap((text, i) =>
      new Script(text, i + 1, options.extended, parts).read(),
    );
    if (!options.files.length) throw new SedError('no input files', 4);
    return await edit(steps, options, input, parts);
  } catch (error) {
    if (!(error instanceof SedError)) throw error;
    ctx.stderr.write(`sed: ${error.message}\n`);
    return error.status;
  } finally {
    input.close();
  }
}
