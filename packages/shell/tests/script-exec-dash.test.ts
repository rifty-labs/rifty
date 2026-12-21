import { spawnSync } from 'node:child_process';
import {
  constants,
  accessSync,
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { NotImplementedError } from '@riftydev/io';
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { SHELL_RUN_PROGRAM_NAMES } from '../src/command-names.ts';
import {
  COMMANDS,
  DASH_BUILTINS,
  KEYWORDS,
  PROGRAMS,
  TEST_BINARY,
  TEST_UNARY,
  type Use,
} from '../src/script-commands.ts';
import { runScriptFile } from '../src/script-execution.ts';
import { handedOff } from './_sh-handoff.ts';

/**
 * Generated sh files run by live dash and by rifty's executor. Operands come from a wide pool
 * (spaces, multibyte, trailing `/`, backslashes, operator-like words, long numbers) and each
 * command's own check (`COMMANDS`, script-commands.ts) sorts them: what it admits must equal
 * dash (stdout, stderr, status); what it refuses must be refused — (a) literal: in preflight,
 * nothing run; (b) known only when run: at the command, its words expanded, output so far equal
 * to dash's run of the file up to it; (c) an `exec` target: judged by its canonical path at the
 * `exec` — 127/126 as dash, node or a sh file taking the process, another program refused.
 * Fixed seeds in the gate; `RIFTY_SH_SEEDS=<from>-<to>` soaks a range. A red names its seed.
 */

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * `node` for dash and the handoff: the Node running these tests, first on `PATH` (a runner
 * may have none in `/usr/bin`). rifty's machine keeps it at `/usr/bin/node` (this dir is not
 * in its file system); dash's output reads `<NODE_DIR>/` as `/usr/bin/`, nothing else.
 */
const NODE_DIR = mkdtempSync(join(tmpdir(), 'rifty-sh-node-'));
symlinkSync(process.execPath, join(NODE_DIR, 'node'));
afterAll(() => rmSync(NODE_DIR, { recursive: true, force: true }));
const ENV = { PATH: `${NODE_DIR}:/usr/bin:/bin` };
const asRifty = (text: string): string => text.replaceAll(`${NODE_DIR}/`, '/usr/bin/');
/** dash's copy of a script: rifty's `/usr/bin//node` is this Node (a runner may have no `/usr/bin/node`). */
const hostNode = (text: string): string => text.replaceAll('/usr/bin//node', `${NODE_DIR}//node`);
/** Operands of every shape the commands see; `random()` adds strings from `CHARS`. */
const POOL = [
  ...['', 'a', 'a b', ' x', 'é', '日本', 'x/', 'x//y', '/', '//a', '.', '..', 'a/b/', 'é/ü'],
  ...['./tool', 'tool', 'tool/', 'sub', 'sub/', 'plain', 'odd', 'link', 'dangling', 'absent'],
  ...['-', '-n', '-e', '-s', '-x', '-z', '-f', '-d', '--', '-v', '-V', '-p', '-a', '-o'],
  ...['!', '=', '!=', '(', ')', '-eq', '-lt', '-ge', '-ne', '<', '-nt'],
  ...['0', '00', '007', '7', '255', '256', '-1', '-0', '+1', ' 4', '4 ', '1e3', '0x10'],
  ...['2147483648', '999999999999999', '9999999999999999', '-999999999999999'],
  ...['a\\tb', '\\0101', '\\c', 'a\\', '\\\\', 'a*', '?', '[a]', ']', '[', 'a\nb', "it's"],
  ...['s/a/b/', 's,\\\\,/,g', 's§a§b§', 's/a/b/g', 's/./x/', 's|a\\|b|c|', 'sxaxbx', 's a b '],
  ...['s/a/b', 's/a/&/', 's#a#\\#b#', 's/a/b/2', 's:o:a\\:b:g', 's/日/x/'],
  ...['cygpath', 'if', 'then', 'source', 'bg', 'chdir', 'cat', 'node', 'sh', 'ps', 'kill'],
  ...['sed', 'printf', 'exit', 'echo', 'test', 'x.y', 'a-b', '_x', 'A1', 'uname', 'dirname'],
];
const CHARS = [...'aé日 /.-_\\*?[]\'"$!=0123s|,§\t~:'];
const hosted = new Map<string, boolean>();
/** Names `command -v` finds alike here and in rifty: builtins, reserved words, programs both have, none. */
const NAMES = [
  ...[...DASH_BUILTINS, ...KEYWORDS].filter((n) => /^[A-Za-z_]/u.test(n)),
  ...[...PROGRAMS].filter((n) => /^[A-Za-z_]/u.test(n) && onHost(n)),
  ...['absent', 'cygpath', 'source', 'tool', 'tool2', 'x.y'],
];
function onHost(name: string): boolean {
  if (!hosted.has(name))
    hosted.set(
      name,
      spawnSync('/bin/dash', ['-c', `command -v ${name}`], { env: ENV }).status === 0,
    );
  return hosted.get(name)!;
}

/** Expansions dash and rifty expand alike (curated: their values are inside every table). */
const WORDS = [
  ...['a', "'b c'", '"d  e"', "''", 'x~y', '"~"', "'*'", '"?"', '$1', '"$1"', '"$@"', '$@'],
  ...['"$#"', '$?', '"$?"', '$v', '"$v"', '${w}', '"${w}x"', 'p"$@"q', '$(echo s)'],
  ...['"$(echo "$v")"', '`echo t`', '-n', '!', '=', '"$0"', 'é', "'日 本'", '"${1}"'],
];
const VALUES = [
  ...['x', "'a b'", "''", '"$1"', '$1', '"$@"', '$@', 'a~b', 'p:q', '$(echo s)', '"$v$w"'],
  ...['${w}-', '"$?"', '-n', 'é'],
];
const ARGS = ['a b', '', 'c', '-n', '!', 'x~y', 'é'];
const QUOTED = ['"$v"', '"$w"', '"$1"', '"$#"', '"$?"', "''", 'a', '"!"', '"="', '"-n"', '"-z"'];
const NUMBERS = ['0', '1', '12', '"$#"', '"$?"', '-3', '007'];
const REDIRECTS = [
  ...['>/dev/null', '2>/dev/null', '>&2', '2>&1', '2>&1 >/dev/null', '</dev/null'],
  '>/dev/null 2>&1',
];
const DELIMITERS = ['/', ',', '|', '#', ':', '@', '!', '%', ';', '=', '_', '~', '-'];
const PATTERNS = ['a', '"b c"', '-n', "''", 'x*', '?', '??', '*CYGWIN*', '"*"', '*a?', '!', '" "'];
const PATHS = [
  'sub:$PATH',
  '.:$PATH',
  ':$PATH',
  '/usr//bin:/bin',
  '"$PWD/bin:$PATH"',
  'bin/:$PATH',
  'deep/..:$PATH',
  'missing/..:$PATH',
];

const quote = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`;
const TOP: Use = { top: true, piped: false, redirected: false, own: false };
const PIPED: Use = { ...TOP, piped: true };

/** Whether the table admits `name argv` (a refusal by name: no). */
function admitted(name: string, argv: readonly string[], use: Use): boolean {
  try {
    COMMANDS[name]!(argv, use);
    return true;
  } catch (error) {
    if (error instanceof NotImplementedError) return false;
    throw error;
  }
}

class Generator {
  /** `positional`: whether words read `$1`/`$@` (off where argv is drawn outside the tables). */
  constructor(
    private readonly r: () => number,
    private readonly positional = true,
  ) {}
  /** `list` without words that read the positional parameters, unless they are drawn inside. */
  from(list: readonly string[]): readonly string[] {
    return this.positional ? list : list.filter((w) => !/\$(?:1|@|\{1\})/u.test(w));
  }
  pick<T>(list: readonly T[]): T {
    return list[Math.floor(this.r() * list.length)]!;
  }
  below(n: number): number {
    return Math.floor(this.r() * n);
  }
  chance(p: number): boolean {
    return this.r() < p;
  }
  words(max: number, from = WORDS): string {
    return Array.from({ length: this.below(max + 1) }, () => this.pick(this.from(from))).join(' ');
  }
  operand(): string {
    if (this.chance(0.7)) return this.pick(POOL);
    return Array.from({ length: this.below(7) }, () => this.pick(CHARS)).join('');
  }
  /** Raw words for `name`, any shape: the table sorts them. */
  argv(name: string): string[] {
    const ops = ['!', ...TEST_UNARY, ...Object.keys(TEST_BINARY)];
    const word = (): string =>
      name === 'sed' && this.chance(0.6)
        ? this.sedScript(true)
        : (name === 'test' || name === '[') && this.chance(0.4)
          ? this.pick(ops)
          : name === 'command' && this.chance(0.5)
            ? this.pick(['-v', ...NAMES])
            : this.operand();
    // A program only this machine has (`link`): `command -v` tells machines apart, not shells.
    const known = (w: string): string =>
      name === 'command' && /^[A-Za-z_][\w.-]*$/u.test(w) && !NAMES.includes(w) && onHost(w)
        ? 'absent'
        : w;
    const argv = Array.from({ length: this.below(name === 'test' || name === '[' ? 6 : 4) }, () =>
      known(word()),
    );
    if (name === '[' && this.chance(0.8)) argv.push(']');
    return argv;
  }
  /** Words `name` admits (literal, quoted), or `undefined` after a few draws. */
  inside(name: string, use: Use): string | undefined {
    for (let i = 0; i < 30; i++) {
      const argv = this.argv(name);
      // `-s`/`-x`: their file decides admission when run (third family), not the table.
      const fsDecided =
        (name === 'test' || name === '[') && argv.some((w) => w === '-s' || w === '-x');
      if (!fsDecided && admitted(name, argv, use)) return argv.map(quote).join(' ');
    }
  }
  /** `s<d>…<d>…<d>[g]`; `any`: delimiter and text from all of printable ASCII and beyond. */
  sedScript(any = false): string {
    const d = any ? this.pick([...DELIMITERS, ...'.*[]^$&\\a §']) : this.pick(DELIMITERS);
    const text = () =>
      Array.from({ length: 1 + this.below(3) }, () =>
        this.pick(
          any
            ? ['a', 'o', ' ', `\\${d}`, '\\\\', ...'.*&^é\\']
            : ['a', 'b', 'o', ' ', `\\${d}`, '\\\\'],
        ),
      ).join('');
    return `s${d}${text()}${d}${this.chance(0.3) ? '' : text()}${d}${this.pick(['', 'g', ...(any ? ['2', 'p'] : [])])}`;
  }
  test(): string {
    const binary = this.pick(Object.keys(TEST_BINARY));
    const operand = () =>
      binary === '=' || binary === '!=' ? this.pick(this.from(QUOTED)) : this.pick(NUMBERS);
    const form = this.pick([
      () => (this.chance(0.3) ? '' : this.pick(this.from(QUOTED))),
      () => {
        const op = this.pick([...TEST_UNARY]);
        // `-s` of a directory, `-x` of mixed bits: refused (rifty's file system decides).
        const files =
          op === '-s'
            ? ['tool', 'plain', 'absent', 'tool/']
            : ['tool', 'sub', 'plain', 'absent', 'sub/', 'tool/', 'link', 'dangling'];
        return `${op} ${this.pick([...this.from(QUOTED), ...files])}`;
      },
      () => `${operand()} ${binary} ${operand()}`,
    ])();
    return `${this.chance(0.4) ? '! ' : ''}${form}`.trim();
  }
  readonly args: Readonly<Record<string, () => string>> = {
    ':': () => this.words(2),
    true: () => this.words(2),
    false: () => this.words(2),
    echo: () => this.words(3),
    exit: () =>
      this.pick(['', '0', '3', '"$?"', '255', '007', '300', '+7', '" 1"', '1 2', '-1', 'x', '""']),
    export: () =>
      `${this.pick(['v', 'w'])}${this.chance(0.6) ? `=${this.pick(this.from(VALUES))}` : ''}`,
    command: () => `-v ${this.pick(NAMES)}`,
    test: () => this.test(),
    '[': () => `${this.test()} ]`,
    dirname: () =>
      this.pick([
        '"$0"',
        '"x/$v"',
        ...POOL.filter((w) => admitted('dirname', [w], TOP)).map(quote),
      ]),
    uname: () => this.pick(['', '-s']),
    sed: () => quote(this.sedScript()),
    exec: () => 'node t.cjs',
  };
  simple(): string {
    const name = this.pick(Object.keys(COMMANDS).filter((n) => n !== 'exec' && n !== 'exit'));
    const prefix = this.chance(0.2)
      ? `${this.pick(['v', 'w', 'PATH'])}=${this.pick(['x', "'a b'", '/absent', '"$v"'])} `
      : '';
    // A literal draw the table admits, or a curated form with expansions.
    const words =
      (this.chance(0.4) && this.inside(name, name === 'sed' ? PIPED : TOP)) || this.args[name]!();
    const command =
      name === 'sed'
        ? `echo ${this.pick(['ab', "'a/b,c'", "'o|a#b'", '"$v"', "'é a'"])} | ${prefix}sed ${words}`
        : `${prefix}${name} ${words}`;
    const assign = () => `${this.pick(['v', 'w'])}=${this.pick(this.from(VALUES))}`;
    const line = this.pick([() => command, assign, () => `${assign()} ${assign()}`])();
    // dash applies a command's redirects while expanding its assignments: outside, so none here.
    return (
      line + (!prefix && line === command && this.chance(0.15) ? ` ${this.pick(REDIRECTS)}` : '')
    );
  }
  statement(depth: number): string {
    if (depth <= 0) return this.simple();
    const list = () => this.list(depth - 1, 1 + this.below(2));
    const status = this.chance(0.5) ? '; echo "s$?"' : '';
    return this.pick([
      () => this.simple(),
      () => this.simple(),
      () => `${this.simple()} | ${this.pick(['true', `sed ${quote(this.sedScript())}`])}`,
      () => `${this.simple()} ${this.pick(['&&', '||'])} ${this.simple()}`,
      () =>
        `if ${list()}; then ${list()};${this.chance(0.5) ? ` else ${list()};` : ''} fi${this.chance(0.2) ? ` ${this.pick(REDIRECTS)}` : ''}${status}`,
      () =>
        `case ${this.pick(this.from(WORDS))} in ${this.pick(PATTERNS)}) ${list()};; ${this.pick(['*', 'c|d', '"*"', '?*'])}) ${this.chance(0.5) ? list() : ''};; esac${status}`,
      () => `(${list()})${this.chance(0.3) ? ` ${this.pick(REDIRECTS)}` : ''}${status}`,
      () => `(exit ${this.pick(['0', '3', '255'])})${status}`,
      // Captured output may hold `*`/`?` (outside unquoted): into `c`, never expanded.
      () => `c=$( ${list()})${status}`,
      () => `PATH=${this.pick(PATHS)}`,
    ])();
  }
  list(depth: number, n: number): string {
    return Array.from({ length: n }, () => this.statement(depth)).join('; ');
  }
  /** The file's last statement may end the process: `exit`, or `exec` handing it to a program. */
  ending(): string {
    return this.pick([
      () => '',
      () => `exit ${this.args.exit!()}`,
      () =>
        `${this.chance(0.5) ? `${this.pick(['v', 'X'])}=${this.pick(['x', "'a b'"])} ` : ''}exec node t.cjs ${this.words(2)}`,
      () => `exec ${this.pick(EXEC_RUN)}`,
      () => `PATH="$PWD/bin:$PATH"; exec ${this.pick(['tool y', 'absent'])}`,
      () =>
        `e=${this.pick(['echo', 'sed', 'node', 'exit', 'export'])}; PATH=/absent; exec $e t.cjs`,
      () => 'exec',
    ])();
  }
  /** `lines`: the statements; a quoted word may span lines of `source`. */
  script(end = true): { source: string; lines: string[]; args: string[] } {
    const lines = Array.from({ length: 3 + this.below(5) }, () => this.statement(2));
    const last = end ? this.ending() : '';
    if (last) lines.push(last);
    const args = Array.from({ length: this.below(3) }, () => this.pick(ARGS));
    return { source: lines.join('\n'), lines, args };
  }
}

/** Spellings of `exec` targets rifty judges by canonical path: those it runs, then those it refuses. */
const EXEC_RUN = [
  ...['./absent', './sub', './sub/', './bad', './tool z', '"$PWD/tool"', '/bin/sh ./tool q'],
  ...['./tool/', './link q', './dangling', './/sub/../tool r', './sub/./tool2 s', 'sub/tool2'],
  ...['/bin//sh ./tool', '/usr/bin/../bin/sh ./tool', 'node t.cjs', '/usr/bin//node t.cjs'],
  ...['exit', 'export', '"$PWD/link"', 'tool2', 'sub'],
  // Each component as execve walks it: `deep/..` is `sub`, a file or missing dir stops the walk.
  ...['./deep/../tool2 t', '/bin/sh ./deep/../tool2 u', './missing/../tool', './tool/.'],
  ...['/bin/sh/ ./tool', './deep/./tool2/', '"$PWD/deep/../tool2" w'],
];
const EXEC_TARGETS = [
  ...EXEC_RUN,
  ...['echo hi', 'cat', 'ps', '/bin/./echo hi', '/bin//sh -c "echo x"', 'sed', 'dirname a'],
  ...['node --no-warnings t.cjs', 'sh -c "echo y"', '/usr/bin/../bin/sh'],
];

/** Prints its arguments, all of stdin and `v`/`w`/`X` from its environment, exits 7. */
const CHILD =
  "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{const e=process.env;console.log(JSON.stringify([process.argv.slice(2),i,e.v,e.w,e.X]));process.exitCode=7})";
const INPUT = 'in\nput\n';
const FILES: Readonly<Record<string, [string, number]>> = {
  tool: ['#!/bin/sh\necho "tool:$0:$#:$1:$v"', 0o755],
  'bin/tool': ['#!/bin/sh\necho "bin:$0:$#:$1"', 0o755],
  'sub/tool2': ['#!/bin/sh\necho "tool2:$0:$#:$1"', 0o755],
  'sub/inner/.keep': ['', 0o644],
  bad: ['#!/no/such/interpreter\n', 0o755],
  // Test operands only: rifty does not check a file's execute bit when it starts (declared ceiling).
  plain: ['p', 0o644],
  odd: ['o', 0o610],
  't.cjs': [CHILD, 0o644],
  // Interpreter chains: what the interpreter gets in the file's place.
  interp: ['#!/bin/sh\necho "interp:$0:$#:$1:$2"', 0o755],
  chain: ['#!/usr/bin/env {cwd}/interp\n', 0o755],
  envrel: ['#!/usr/bin/env ./deep/../tool2\n', 0o755],
  main: ['#!/usr/bin/env -S node t.cjs\n', 0o755],
};
const LINKS: Readonly<Record<string, string>> = {
  link: 'tool',
  dangling: 'absent',
  deep: 'sub/inner',
  chainlink: 'chain',
  mainlink: 'main',
  lbin: 'sub',
  'bin2/runsh': '/bin/sh',
  'bin2/chainsh': 'runsh',
};

const root = mkdtempSync(join(tmpdir(), 'rifty-sh-gen-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(name: string, source: string) {
  const cwd = join(root, name);
  made.push(cwd);
  const fs = new MemoryFsSync();
  const files = { ...FILES, 'test.sh': [`#!/bin/sh\n${source}\n`, 0o644] as [string, number] };
  mkdirSync(join(cwd, 'sub'), { recursive: true });
  fs.mkdirSync(join(cwd, 'sub'), { recursive: true });
  for (const [file, [text, mode]] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    fs.mkdirSync(dirname(join(cwd, file)), { recursive: true });
    const own = text.replaceAll('{cwd}', cwd);
    writeFileSync(join(cwd, file), file === 'test.sh' ? hostNode(own) : own, { mode });
    fs.writeFileSync(join(cwd, file), new TextEncoder().encode(own), mode);
  }
  for (const [link, target] of Object.entries(LINKS)) {
    mkdirSync(dirname(join(cwd, link)), { recursive: true });
    fs.mkdirSync(dirname(join(cwd, link)), { recursive: true });
    symlinkSync(target, join(cwd, link));
    linkView(fs).symlinkSync(target, join(cwd, link));
  }
  writeFileSync(join(cwd, '.stdin'), INPUT);
  return { cwd, fs };
}

function capture() {
  const chunks: Buffer[] = [];
  return {
    write: (data: string | Uint8Array) => void chunks.push(Buffer.from(data)),
    text: () => Buffer.concat(chunks).toString(),
  };
}

/** `file argv` on this machine, its stdin the process's (a file). */
function run(cwd: string, file: string, argv: readonly string[], env: Record<string, string>) {
  const fd = openSync(join(cwd, '.stdin'), 'r');
  const r = spawnSync(file, argv, { cwd, env, stdio: [fd, 'pipe', 'pipe'], encoding: 'utf8' });
  closeSync(fd);
  if (r.error) throw r.error;
  return r;
}

type Outcome = readonly [status: number | null, stdout: string, stderr: string];
/**
 * dash's run of `test.sh`; with `like`, again (≤20 runs) until `like` holds: dash runs a
 * pipeline's stages at once, their stderr may interleave; rifty's run in turn, one of dash's orders.
 */
function dash(cwd: string, args: readonly string[], like?: (r: Outcome) => boolean): Outcome {
  for (let i = 0; ; i++) {
    const r = run(cwd, '/bin/dash', ['./test.sh', ...args], ENV);
    const outcome = [r.status, asRifty(r.stdout), asRifty(r.stderr)] as const;
    if (!like || like(outcome) || i === 19) return outcome;
  }
}
const same = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

function start(fs: MemoryFsSync, cwd: string, args: readonly string[]) {
  const stdout = capture();
  const stderr = capture();
  const end = runScriptFile('./test.sh', args, { cwd, env: ENV, fileSystem: fs, stdout, stderr });
  return { end, stdout, stderr };
}

/** rifty's run, its handoffs as the Worker takes them; node the real program on the untouched stdin. */
function rifty(fs: MemoryFsSync, cwd: string, args: readonly string[]) {
  return handedOff(
    fs,
    { cwd, env: ENV, args, stdout: capture(), stderr: capture() },
    (argv, at) => {
      const r = run(at.cwd, process.execPath, argv, { ...at.env });
      return [r.status, r.stdout, r.stderr];
    },
  );
}

const range = /^(\d+)-(\d+)$/u.exec(process.env.RIFTY_SH_SEEDS ?? '');
/** Seeds a soak found reds with, kept in the gate after their fix. */
const FIXED: readonly number[] = [
  ...[
    337, 1192, 1514, 1920, 2717, 2858, 5400, 5570, 6576, 6900, 7200, 7239, 8301, 8402, 8977, 9461,
  ],
];
const SEEDS = range
  ? Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => Number(range[1]) + i)
  : [...Array.from({ length: 48 }, (_, i) => i + 1), ...FIXED];
const linux = process.platform === 'linux';

describe.runIf(linux)('generated sh files: admitted forms run as dash', () => {
  it('generates every command of the table', () => {
    expect(Object.keys(new Generator(random(0)).args).sort()).toEqual(Object.keys(COMMANDS).sort());
  });
  it.each(SEEDS)('seed %i', async (seed) => {
    const { source, args } = new Generator(random(seed)).script();
    const { cwd, fs } = fixture(`run-${seed}`, source);
    const ours = await rifty(fs, cwd, args);
    expect(ours, `${source}\nargs ${JSON.stringify(args)}`).toEqual(
      dash(cwd, args, (r) => same(r, ours)),
    );
  });
});

/** Forms outside the tables; `top`: an `exec` form of the script's own shell. */
function outside(g: Generator): [source: string, top?: true] {
  return g.pick<() => [string, true?]>([
    () => {
      const name = g.pick(Object.keys(COMMANDS).filter((n) => n !== 'exec'));
      const use = name === 'sed' ? PIPED : TOP;
      for (let i = 0; i < 50; i++) {
        const argv = g.argv(name);
        if (!admitted(name, argv, use))
          return [`${name === 'sed' ? 'echo a | ' : ''}${name} ${argv.map(quote).join(' ')}`];
      }
      return ['printf x'];
    },
    () => [`${g.pick([...DASH_BUILTINS].filter((n) => !Object.hasOwn(COMMANDS, n)))} a`],
    () => [
      `echo a ${g.pick(['0>/dev/null', '1</dev/null', '2</dev/null', '0>&1', '1>&0', '>out', '>>out', '<in'])}`,
    ],
    () => [
      `case x in ${g.pick(['[xy]', '"$v"', '$1', '"$@"', 'é', '"é"', '$(echo x)', '`echo x`'])}) :;; esac`,
    ],
    () => [
      g.pick(['echo "${00}"', 'echo ${01}', 'echo $*', 'echo ${x:-y}', 'echo $((1))', 'echo $$']),
    ],
    () => [
      `${g.pick(['a=$(echo A >&2)', 'v=x'])} ${g.pick(['', 'echo ok ', ': '])}${g.pick(REDIRECTS)}`,
    ],
    () => [g.pick(['echo [$v]1', 'echo a[$v]', 'echo [a"1"]1', 'echo *', 'echo ?x'])],
    () => [g.pick(['x=~/a', 'echo ~', 'IFS=:', 'f() { :; }', 'sleep 1 &', 'cat <<E\nE'])],
    () => [g.pick(['(exec node t.cjs)', 'v=$(exec node t.cjs)', 'exec node t.cjs | true'])],
    () => [`exec node t.cjs ${g.pick(REDIRECTS)}`, true],
    () => [
      `exec ${g.pick(['node --no-warnings t.cjs', 'sh -c x', '/bin//sh -c x', '/usr/bin/../bin/./sh -c x'])}`,
      true,
    ],
  ])();
}
const PLACES: [place: (x: string) => string, top?: true][] = [
  [(x) => x, true],
  [(x) => `if false; then ${x}; fi`, true],
  [(x) => `if true; then :; else ${x}; fi`, true],
  [(x) => `case q in z) ${x};; esac`, true],
  [(x) => `false && ${x}`, true],
  [(x) => `(${x})`],
  [(x) => `v=$( ${x})`],
  [(x) => `echo "$( ${x})"`],
  [(x) => `${x} | true`],
];

describe.runIf(linux)('generated sh files: refusals before any effect', () => {
  it.each(SEEDS)('seed %i', async (seed) => {
    const g = new Generator(random(1_000_000 + seed));
    const { lines, args } = g.script(false);
    const [form, topOnly] = outside(g);
    const [place] = g.pick(PLACES.filter(([, top]) => top || !topOnly));
    lines.splice(g.below(lines.length + 1), 0, place(form));
    const script = lines.join('\n');
    const { cwd, fs } = fixture(`refuse-${seed}`, script);
    const before = fs.readdirSync(cwd);
    const { end, stdout, stderr } = start(fs, cwd, args);
    const outcome = await end.catch((error: unknown) => error);
    expect(outcome, script).toBeInstanceOf(NotImplementedError);
    expect([stdout.text(), stderr.text(), fs.readdirSync(cwd)], script).toEqual(['', '', before]);
  });
});

/** rifty's refusal of `form` after `source`: its output so far equals dash's run of `oracle` (`source` alone). */
async function refusedAfter(
  name: string,
  source: string,
  form: string,
  args: readonly string[],
  oracle = source,
) {
  const { cwd, fs } = fixture(name, `${source}\n${form}`);
  writeFileSync(join(cwd, 'test.sh'), `#!/bin/sh\n${oracle}\n`);
  const { end, stdout, stderr } = start(fs, cwd, args);
  expect(await end.catch((error: unknown) => error), `${source}\n${form}`).toBeInstanceOf(
    NotImplementedError,
  );
  const ours = [stdout.text(), stderr.text()];
  const [, out, err] = dash(cwd, args, (r) => same(r.slice(1), ours));
  expect(ours, `${source}\n${form}`).toEqual([out, err]);
}

describe.runIf(linux)('generated sh files: words known when run, judged by the table', () => {
  it.each(SEEDS)('seed %i', async (seed) => {
    const g = new Generator(random(2_000_000 + seed), false);
    const { source } = g.script(false);
    const name = g.pick(Object.keys(COMMANDS).filter((n) => n !== 'exec'));
    const argv = g.argv(name);
    const form = name === 'sed' ? 'echo a | sed "$@"' : `${name} "$@"`;
    const script = `${source}\n${form}; echo "s$?"`;
    if (!admitted(name, argv, name === 'sed' ? PIPED : TOP))
      return refusedAfter(`reach-${seed}`, source, form, argv);
    const { cwd, fs } = fixture(`reach-${seed}`, script);
    try {
      const ours = await rifty(fs, cwd, argv);
      expect(ours, `${script}\nargs ${JSON.stringify(argv)}`).toEqual(
        dash(cwd, argv, (r) => same(r, ours)),
      );
    } catch (error) {
      // What the file system decides (`-s` of a directory, `-x` of mixed bits) is judged when run.
      if (
        !(
          error instanceof NotImplementedError &&
          /^(?:-s|-x) /u.test(error.message.split('(')[1] ?? '')
        )
      )
        throw error;
      await refusedAfter(`reach-fs-${seed}`, source, form, argv);
    }
  });
  it.each(SEEDS)('a program, seed %i', async (seed) => {
    const g = new Generator(random(3_000_000 + seed));
    const { source, args } = g.script(false);
    const programs = [...SHELL_RUN_PROGRAM_NAMES].filter(
      (n) => !Object.hasOwn(COMMANDS, n) && !DASH_BUILTINS.has(n),
    );
    const before = `${source}\necho early`;
    if (g.chance(0.2)) {
      // Its words expanded first, as sh does; the program itself never starts.
      const words = '"$(echo leak >&2; echo ./a)" "$1"';
      return refusedAfter(`words-${seed}`, before, `cat ${words}`, args, `${before}\n: ${words}`);
    }
    const form = g.pick([
      () => `${g.pick([...programs, './tool', 'node', '/bin/echo', 'source', 'cygpath'])} a`,
      () =>
        `c=${g.pick([...programs, ...DASH_BUILTINS].filter((n) => !Object.hasOwn(COMMANDS, n) && n !== '.'))}; $c a`,
    ])();
    await refusedAfter(`program-${seed}`, before, form, args);
  });
});

/** Where execvp lands for `target` on `path`: a program of a program dir (by canonical dir), or not. */
function landing(cwd: string, target: string, path: string): string | undefined {
  const at = (p: string) => (p.startsWith('/') ? p : join(cwd, p));
  const runnable = (p: string): boolean => {
    try {
      accessSync(at(p), constants.X_OK);
      return statSync(at(p)).isFile();
    } catch {
      return false;
    }
  };
  const found = target.includes('/')
    ? target
    : path
        .split(':')
        .map((e) => (e ? `${e}/${target}` : target))
        .find(runnable);
  if (found === undefined) return;
  let dir: string;
  try {
    dir = realpathSync(dirname(at(found).replace(/\/+$/u, '')));
  } catch {
    return;
  }
  if (dir === realpathSync(NODE_DIR)) return 'node';
  const name = basename(found);
  return dir === '/usr/bin' || dir === '/bin' ? name : undefined;
}

describe.runIf(linux)('generated sh files: exec targets by their canonical path', () => {
  it.each(SEEDS)('seed %i', async (seed) => {
    const g = new Generator(random(4_000_000 + seed));
    const { source, args } = g.script(false);
    const path = g.pick(['', ...PATHS]);
    const spelled = g.pick(EXEC_TARGETS);
    const viaWord = g.chance(0.4);
    const [target, ...rest] = spelled.split(' ');
    const set = path ? `PATH=${path}; ` : '';
    const form = viaWord
      ? `${set}t=${target}; exec "$t" ${rest.join(' ')}`
      : `${set}exec ${spelled}`;
    const script = `${source}\necho early\n${form}`;
    const { cwd, fs } = fixture(`exec-${seed}`, script);
    // `PATH` as dash has it at the `exec` (`PATH=x :` before a special builtin stays set).
    writeFileSync(join(cwd, 'path.sh'), `#!/bin/sh\n${source}\n${set}\nprintf '\\n%s' "$PATH"\n`);
    const at = run(cwd, '/bin/dash', ['./path.sh', ...args], ENV)
      .stdout.split('\n')
      .at(-1)!;
    const program = landing(cwd, hostNode(target!.replaceAll('"', '').replace('$PWD', cwd)), at);
    // rifty's process becomes node (no options) or a sh file only.
    const refused =
      program !== undefined &&
      !(program === 'node' && !rest[0]?.startsWith('-')) &&
      !(program === 'sh' && rest[0] !== undefined && !rest[0].startsWith('-'));
    if (!admitted('exec', spelled.replaceAll('"', '').split(' '), TOP)) {
      // A form the table refuses (`exec sh -c …`, `exec node --opt`), whatever `PATH` finds:
      // literal in preflight, through `$t` when reached.
      if (viaWord)
        return refusedAfter(
          `exec-w-${seed}`,
          `${source}\necho early\n${set}t=${target}`,
          `exec "$t" ${rest.join(' ')}`,
          args,
        );
      const { end, stdout, stderr } = start(fs, cwd, args);
      expect(await end.catch((error: unknown) => error), script).toBeInstanceOf(
        NotImplementedError,
      );
      expect([stdout.text(), stderr.text()], script).toEqual(['', '']);
      return;
    }
    if (!refused) {
      const ours = await rifty(fs, cwd, args);
      expect(ours, `${script}\nargs ${JSON.stringify(args)}`).toEqual(
        dash(cwd, args, (r) => same(r, ours)),
      );
      return;
    }
    await refusedAfter(
      `exec-r-${seed}`,
      `${source}\necho early\n${set}`,
      viaWord ? `t=${target}; exec "$t" ${rest.join(' ')}` : `exec ${spelled}`,
      args,
    );
  });
});

/**
 * What an `exec` target sees, by the spelling axes that escaped the table above (Decision 167):
 * a relative spelling from a cwd reached through a link (`deep` → `sub/inner`, its logical `PWD`
 * inherited), a `PATH` the script sets but does not export with an empty environment,
 * `#!/usr/bin/env <interp>` chains (by path, on `PATH`, through a link, `./deep/../tool2`) and
 * `env -S node t.cjs`. Each runs, as dash.
 */
const SPELLINGS = [
  ...['./chain c', 'chain c', './chainlink c', '"$PWD/chain" c', './envrel', 'envrel e'],
  ...['./main m', 'main m', './mainlink m', 'runsh ./tool r', 'chainsh ./tool s', 'tool2 a'],
  ...['../tool2 b', './../tool2', '../../tool d', '../../chain c', 'node ../../t.cjs n'],
  ...['./tool', 'tool z', '../inner/../tool2 f', 'node t.cjs'],
];
const SPELLING_PATHS = ['.', '', 'sub', 'bin2', 'lbin', '..', '../..', 'deep/..', 'lbin/../bin2'];

describe.runIf(linux)('generated sh files: what an exec target sees, by spelling', () => {
  it.each(SEEDS)('seed %i', async (seed) => {
    const g = new Generator(random(5_000_000 + seed));
    const from = g.pick(['', 'deep']);
    const empty = g.chance(0.5);
    const entries = Array.from({ length: 1 + g.below(2) }, () => g.pick(SPELLING_PATHS));
    // An empty environment has no `PATH` to append (dash's default differs: declared).
    const rest = empty ? `${NODE_DIR}:/usr/bin:/bin` : '$PATH';
    const set = empty || g.chance(0.7) ? `PATH=${[...entries, rest].join(':')}; ` : '';
    // With no environment, env's own default `PATH` finds the host's node (a runner may have none):
    // `env -S node` drawn with an environment only.
    const spelled = g.pick(empty ? SPELLINGS.filter((x) => !x.includes('main')) : SPELLINGS);
    const [target, ...words] = spelled.split(' ');
    const form = g.chance(0.4)
      ? `${set}t=${target}; exec "$t" ${words.join(' ')}`
      : `${set}exec ${spelled}`;
    const { cwd: base, fs } = fixture(`spelling-${seed}`, form);
    const cwd = join(base, from);
    if (from) {
      // The script and stdin where the linked cwd physically is.
      const text = `#!/bin/sh\n${form}\n`;
      writeFileSync(join(base, 'sub/inner/test.sh'), text);
      fs.writeFileSync(join(base, 'sub/inner/test.sh'), new TextEncoder().encode(text), 0o644);
      writeFileSync(join(base, 'sub/inner/.stdin'), INPUT);
    }
    const env: Record<string, string> = {
      ...(empty ? {} : ENV),
      ...(from ? { PWD: cwd } : {}),
    };
    const theirs = (() => {
      const r = run(cwd, '/bin/dash', ['./test.sh'], env);
      return [r.status, asRifty(r.stdout), asRifty(r.stderr)] as const;
    })();
    const ours = await handedOff(
      fs,
      { cwd, env, args: [], stdout: capture(), stderr: capture() },
      (argv, at) => {
        const r = run(at.cwd, process.execPath, argv, { ...at.env });
        return [r.status, r.stdout, r.stderr];
      },
    );
    expect(ours, `cd ${from || '.'}; env ${JSON.stringify(env)}\n${form}`).toEqual(theirs);
  });
});
