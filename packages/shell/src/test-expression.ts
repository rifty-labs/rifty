/**
 * `test` / `[` of a line: bash 5's grammar for a typed line, dash 0.5.12's for `sh -c`, each
 * with its own messages. Fuzzed against both: test-expression.test.ts.
 */
import { NotImplementedError } from '@riftydev/io/internal/primitives';
import type { FsSync } from '@riftydev/vfs';
import { TestError, bashTest } from './bash-test.ts';
import { lstat, reach } from './program-dirs.ts';

export interface TestContext {
  readonly bash: boolean;
  readonly fs: FsSync;
  readonly cwd: string;
  /** `path` is a program of this machine without a file. */
  program(path: string): boolean;
  terminal(fd: number): boolean;
  variable(name: string): boolean;
  option(name: string): boolean;
}

const fail = (message: string): never => {
  throw new TestError(message);
};

const FILE = names('-e -f -d -s -r -w -x -h -L -b -c -p -S -g -u -k -O -G');
export const UNARY = {
  bash: names('-n -z -t -a -o -v -N -R', FILE),
  dash: names('-n -z -t', FILE),
};
const DASH_BINARY = names('= != < > -eq -ne -lt -le -gt -ge -nt -ot -ef');
export const BINARY = { bash: names('==', DASH_BINARY), dash: DASH_BINARY };

function names(list: string, more: Iterable<string> = []): ReadonlySet<string> {
  return new Set([...list.split(' '), ...more]);
}

/** The status, and the diagnostic when it is 2. */
export function evaluateTest(
  name: string,
  words: readonly string[],
  at: TestContext,
): { readonly status: number; readonly message?: string } {
  const bracket = name === '[';
  const last = words.at(-1);
  // dash looks at the word's first character: `[ a = b ]` before a CR is whole.
  if (bracket && !(at.bash ? last === ']' : last?.startsWith(']')))
    return { status: 2, message: `[: missing ${at.bash ? "`]'" : ']'}` };
  const end = words.length - (bracket ? 1 : 0);
  try {
    const result = at.bash
      ? bashTest(
          words.slice(0, end),
          {
            isUnary: (word) => UNARY.bash.has(word),
            isBinary: (word) => BINARY.bash.has(word),
            unary: (operator, operand) => unary(operator, operand, at),
            binary: (left, operator, right) => binary(left, operator, right, at),
          },
          bracket,
        )
      : new DashTest(words.slice(0, end), at).run();
    return { status: result ? 0 : 1 };
  } catch (error) {
    if (!(error instanceof TestError)) throw error;
    return { status: 2, message: `${name}: ${error.message}` };
  }
}

/** dash's test.c, its reading of each word by the ones after it. */
class DashTest {
  private i = 0;
  private args: readonly string[];
  constructor(
    args: readonly string[],
    private readonly at: TestContext,
  ) {
    this.args = args;
  }

  run(): boolean {
    let negate = false;
    for (;;) {
      const { length } = this.args;
      if (length < 1) return negate;
      const binary = length === 3 && BINARY.dash.has(this.args[1]!);
      if ((length === 3 || length === 4) && !binary) {
        if (this.args[0] === '(' && this.args[length - 1] === ')') {
          this.args = this.args.slice(1, -1);
        } else if (this.args[0] === '!') {
          // Not a toggle: `! ! ! a` is true in dash.
          negate = true;
          this.args = this.args.slice(1);
          continue;
        }
      }
      const result = this.or(binary ? 'word' : this.lex());
      if (this.i + 1 < this.args.length)
        fail(`${this.args[this.i]!.replace(/.$/su, '$&: ')}unexpected operator`);
      return result !== negate;
    }
  }

  /** What the word at `i` is: an operator, or `word`; none: `''`. */
  private lex(): string {
    const [text, next, after] = this.args.slice(this.i, this.i + 3);
    if (text === undefined) return '';
    const operator = UNARY.dash.has(text) || BINARY.dash.has(text) || LOGIC.has(text);
    if (!operator || (text === '(' && next === undefined)) return 'word';
    if (UNARY.dash.has(text)) {
      const operand = next === undefined || (after !== undefined && BINARY.dash.has(next));
      if (operand) return 'word';
    }
    return text;
  }

  private or(first: string): boolean {
    let result = false;
    for (let token = first; ; token = this.lex()) {
      result = this.and(token) || result;
      this.i++;
      if (this.lex() !== '-o') break;
      this.i++;
    }
    this.i--;
    return result;
  }

  private and(first: string): boolean {
    let result = true;
    for (let token = first; ; token = this.lex()) {
      result = this.not(token) && result;
      this.i++;
      if (this.lex() !== '-a') break;
      this.i++;
    }
    this.i--;
    return result;
  }

  private not(token: string): boolean {
    if (token !== '!') return this.primary(token);
    this.i++;
    const next = this.lex();
    if (next === '') this.i--;
    return !this.not(next);
  }

  private primary(token: string): boolean {
    if (token === '') return false;
    if (token === '(') {
      this.i++;
      const next = this.lex();
      if (next === ')') return false;
      const result = this.or(next);
      this.i++;
      if (this.lex() !== ')') fail('closing paren expected');
      return result;
    }
    if (UNARY.dash.has(token)) {
      this.i++;
      const operand = this.args[this.i] ?? fail(`${token}: argument expected`);
      return unary(token, operand, this.at);
    }
    const left = this.args[this.i]!;
    this.i++;
    const op = this.lex();
    if (!BINARY.dash.has(op)) {
      this.i--;
      return left !== '';
    }
    this.i++;
    const right = this.args[this.i] ?? fail(`${op}: argument expected`);
    return binary(left, op, right, this.at);
  }
}
const LOGIC = names('! -a -o ( )');

/** strtoimax with blanks around: the exact 64-bit integer. */
function integer(text: string, { bash }: TestContext): bigint {
  const digits = /^[ \t\n\v\f\r]*([+-]?)(\d+)[ \t\n\v\f\r]*$/u.exec(text);
  const value = digits && BigInt(digits[2]!) * (digits[1] === '-' ? -1n : 1n);
  if (value === null || BigInt.asIntN(64, value) !== value)
    return fail(bash ? `${text}: integer expected` : `Illegal number: ${text}`);
  return value;
}

export function binary(left: string, op: string, right: string, at: TestContext): boolean {
  switch (op) {
    case '=':
    case '==':
      return left === right;
    case '!=':
      return left !== right;
    case '<':
      return bytes(left, right) < 0;
    case '>':
      return bytes(left, right) > 0;
    case '-nt':
    case '-ot': {
      const [a, b] = [left, right].map((path) => file(path, at));
      if (op === '-ot') return !!b && (!a || time(a, left) < time(b, right));
      return !!a && (!b || time(a, left) > time(b, right));
    }
    case '-ef': {
      const [a, b] = [left, right].map((path) => file(path, at)?.path);
      return a !== undefined && a === b;
    }
  }
  const [a, b] = [integer(left, at), integer(right, at)];
  if (op === '-eq') return a === b;
  if (op === '-ne') return a !== b;
  if (op === '-lt') return a < b;
  if (op === '-le') return a <= b;
  return op === '-gt' ? a > b : a >= b;
}

/** strcmp: UTF-8's order is the code points'. */
function bytes(left: string, right: string): number {
  const [a, b] = [[...left], [...right]];
  for (const [i, char] of a.entries()) {
    if (b[i] === undefined) return 1;
    const order = char.codePointAt(0)! - b[i]!.codePointAt(0)!;
    if (order !== 0) return order;
  }
  return a.length - b.length;
}

interface Found {
  readonly path: string;
  readonly kind: 'file' | 'dir' | 'other';
  readonly mode?: number;
  readonly size?: number;
  readonly mtime?: number;
  readonly atime?: number;
  readonly socket?: string;
}
const DEVICE = /^\/dev\/(?:null|std(?:in|out|err)|fd\/\d+)$/u;

/** What `path` reaches, its links followed; the devices a redirect knows are no files here. */
function file(path: string, { fs, cwd, program }: TestContext): Found | undefined {
  if (DEVICE.test(path) && path !== '/dev/null') gap(path, 'a descriptor by name');
  if (path === '/dev/null') return { path, kind: 'other', mode: 0o666, size: 0 };
  const reached = reach(fs, cwd, path);
  if (reached.kind === 'missing')
    return reached.path && program(reached.path)
      ? { path: reached.path, kind: 'file', mode: 0o755, size: 1 }
      : undefined;
  const stat = reached.stat ?? fs.statSyncOrNull(reached.path) ?? undefined;
  // A machine directory the store lacks (`/usr`) is an ordinary one.
  return { ...stat, mode: stat?.mode ?? 0o755, path: reached.path, kind: reached.kind };
}

const gap = (what: string, why: string): never => {
  throw new NotImplementedError('shell.test', `${what}: ${why}`);
};
const time = ({ mtime }: Found, path: string): number =>
  mtime ?? gap(path, 'the file system keeps no time for it');

export function unary(op: string, operand: string, at: TestContext): boolean {
  switch (op) {
    case '-n':
      return operand !== '';
    case '-z':
      return operand === '';
    case '-t':
      return at.terminal(Number(integer(operand, at)));
    case '-v':
      return /^\w+$/u.test(operand)
        ? at.variable(operand)
        : gap(`-v ${operand}`, 'an array element');
    case '-o':
      return at.option(operand);
    case '-R':
      // A nameref requires declare -n, refused before it can create one.
      return false;
    case '-h':
    case '-L': {
      const slash = operand.lastIndexOf('/');
      const name = operand.slice(slash + 1);
      const dir = reach(at.fs, at.cwd, slash < 0 ? '.' : operand.slice(0, slash + 1));
      if (name === '' || name === '.' || name === '..' || dir.kind !== 'dir') return false;
      return lstat(at.fs, `${dir.path}/${name}`)?.isSymbolicLink === true;
    }
  }
  const found = file(operand, at);
  if (found === undefined) return false;
  switch (op) {
    case '-N':
      return found.mtime !== undefined && found.atime !== undefined && found.mtime > found.atime;
    case '-f':
      return found.kind === 'file';
    case '-d':
      return found.kind === 'dir';
    case '-s':
      return found.kind === 'dir' || (found.size ?? 0) > 0;
    case '-c':
      return found.path === '/dev/null';
    // The store holds files, directories, links and path sockets only.
    case '-b':
    case '-p':
      return false;
    case '-S':
      return found.socket !== undefined;
    // Every file is the process's own: the owner's bits answer (ADR-0596).
    case '-r':
      return !!((found.mode ?? 0) & 0o400);
    case '-w':
      return !!((found.mode ?? 0) & 0o200);
    case '-x':
      return !!((found.mode ?? 0) & 0o100);
    case '-u':
      return !!((found.mode ?? 0) & 0o4000);
    case '-g':
      return !!((found.mode ?? 0) & 0o2000);
    case '-k':
      return !!((found.mode ?? 0) & 0o1000);
  }
  // Every file is the process's own, a device root's.
  if (op === '-O' || op === '-G') return found.kind !== 'other';
  return true;
}
