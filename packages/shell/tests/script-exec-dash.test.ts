import { spawnSync } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { SHELL_RUN_PROGRAM_NAMES } from '../src/command-names.ts';
import {
  COMMANDS,
  DASH_BUILTINS,
  SED_SPECIAL,
  TEST_BINARY,
  TEST_UNARY,
} from '../src/script-commands.ts';
import { runScriptFile } from '../src/script-execution.ts';

/**
 * Generated sh files from the commands' own tables (script-commands.ts), each
 * run by live dash and by rifty's executor: stdout, stderr and status must
 * match. (a) A literal form outside the tables or a builtin the executor does
 * not carry, put anywhere: refused in preflight, nothing run. (b) A program
 * other than the `exec` operand, or a form known only when run: refused when
 * reached, output so far equal to dash's run of the file up to it. (c) An
 * `exec` target known only when run: judged at the `exec`, as dash (127/126).
 * Fixed seeds: a red names its seed and script.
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

/** Words dash and rifty expand alike: no pathname, `$*`, `${…:…}`, arithmetic or leading `~`. */
const WORDS = [
  'a',
  "'b c'",
  '"d  e"',
  "''",
  'x~y',
  '"~"',
  "'*'",
  '"?"',
  '$1',
  '"$1"',
  '"$@"',
  '$@',
  '"$#"',
  '$?',
  '"$?"',
  '$v',
  '"$v"',
  '${w}',
  '"${w}x"',
  'p"$@"q',
  '$(echo s)',
  '"$(echo "$v")"',
  '`echo t`',
  '-n',
  '!',
  '=',
  String.raw`'a\tb'`,
  '"$0"',
];
const VALUES = [
  'x',
  "'a b'",
  "''",
  '"$1"',
  '$1',
  '"$@"',
  '$@',
  'a~b',
  'p:q',
  '$(echo s)',
  '"$v$w"',
  '${w}-',
  '"$?"',
  '-n',
];
const ARGS = ['a b', '', 'c', '-n', '!', 'x~y'];
const QUOTED = ['"$v"', '"$w"', '"$1"', '"$#"', '"$?"', "''", 'a', '"!"', '"="', '"-n"', '"-z"'];
const NUMBERS = ['0', '1', '12', '"$#"', '" 4"', 'x', '"$?"'];
const REDIRECTS = [
  '>/dev/null',
  '2>/dev/null',
  '>&2',
  '2>&1',
  '2>&1 >/dev/null',
  '</dev/null',
  '>/dev/null 2>&1',
];
const DELIMITERS = ['/', ',', '|', '#', ':'];
/** dash's `test` operators: those outside rifty's tables are refused. */
const DASH_TEST =
  '-b -c -d -e -f -g -h -k -L -n -O -G -p -r -s -S -t -u -w -x -z = != < > -eq -ne -gt -ge -lt -le -nt -ot -ef -a -o ( )'.split(
    ' ',
  );

class Generator {
  constructor(private readonly r: () => number) {}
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
    return Array.from({ length: this.below(max + 1) }, () => this.pick(from)).join(' ');
  }
  /** A form of `test` from the operator tables, after one `!` or none. */
  test(): string {
    const binary = this.pick(Object.keys(TEST_BINARY));
    const operand = () =>
      binary === '=' || binary === '!=' ? this.pick(QUOTED) : this.pick(NUMBERS);
    const form = this.pick([
      () => (this.chance(0.3) ? '' : this.pick(QUOTED)),
      () => {
        const op = this.pick([...TEST_UNARY]);
        // `-s` of a directory is refused: its size is its filesystem's.
        const files =
          op === '-s' ? ['tool', 'plain', 'absent'] : ['tool', 'sub', 'plain', 'absent'];
        return `${op} ${this.pick([...QUOTED, ...files])}`;
      },
      () => `${operand()} ${binary} ${operand()}`,
    ])();
    return `${this.chance(0.4) ? '! ' : ''}${form}`.trim();
  }
  /** `s<d>…<d>…<d>[g]`: literal text, the delimiter and `\` escaped. */
  sed(special?: string): string {
    const d = this.pick(DELIMITERS);
    const text = () =>
      Array.from({ length: 1 + this.below(3) }, () =>
        this.pick(['a', 'b', 'o', ' ', `\\${d}`, '\\\\']),
      ).join('');
    let from = text();
    if (special !== undefined) from = `${from}${special}`;
    return `'s${d}${from}${d}${this.chance(0.3) ? '' : text()}${d}${this.pick(['', 'g'])}'`;
  }
  /** Each command's arguments; the keys are the table's. */
  readonly args: Readonly<Record<string, () => string>> = {
    ':': () => this.words(2),
    true: () => this.words(2),
    false: () => this.words(2),
    echo: () => this.words(3),
    exit: () => this.pick(['', '0', '3', '"$?"']),
    export: () => `${this.pick(['v', 'w'])}${this.chance(0.6) ? `=${this.pick(VALUES)}` : ''}`,
    // Not `node`: dash finds the test's Node outside `/usr/bin` (script-execution.test.ts rows it).
    command: () =>
      `-v ${this.pick([...Object.keys(COMMANDS), 'sh', 'tool', './tool', 'absent', '/bin/sh', 'cat', 'printf'])}`,
    test: () => this.test(),
    '[': () => `${this.test()} ]`,
    dirname: () => this.pick(['"$0"', 'a/b', '//a', "''", '"x/$v"', 'x/', '/', '.']),
    uname: () => this.pick(['', '-s']),
    sed: () => this.sed(),
    exec: () => 'node t.cjs',
  };
  simple(): string {
    const name = this.pick(Object.keys(COMMANDS).filter((n) => n !== 'exec' && n !== 'exit'));
    const prefix = this.chance(0.2)
      ? `${this.pick(['v', 'w', 'PATH'])}=${this.pick(['x', "'a b'", '/absent', '"$v"'])} `
      : '';
    const command =
      name === 'sed'
        ? `echo ${this.pick(['ab', "'a/b,c'", "'o|a#b'", '"$v"', "'a\\\\b'"])} | ${prefix}sed ${this.args.sed!()}`
        : this.pick([
            () => `${prefix}${name} ${this.args[name]!()}`,
            () => `${this.pick(['v', 'w'])}=${this.pick(VALUES)}`,
            () =>
              `${this.pick(['v', 'w'])}=${this.pick(VALUES)} ${this.pick(['v', 'w'])}=${this.pick(VALUES)}`,
          ])();
    return command + (this.chance(0.15) ? ` ${this.pick(REDIRECTS)}` : '');
  }
  statement(depth: number): string {
    if (depth <= 0) return this.simple();
    const list = () => this.list(depth - 1, 1 + this.below(2));
    const status = this.chance(0.5) ? '; echo "s$?"' : '';
    return this.pick([
      () => this.simple(),
      () => this.simple(),
      () => `${this.simple()} | ${this.pick(['true', `sed ${this.sed()}`])}`,
      () => `${this.simple()} ${this.pick(['&&', '||'])} ${this.simple()}`,
      () =>
        `if ${list()}; then ${list()};${this.chance(0.5) ? ` else ${list()};` : ''} fi${this.chance(0.2) ? ` ${this.pick(REDIRECTS)}` : ''}${status}`,
      () =>
        `case ${this.pick(WORDS)} in ${this.pick(['a', '"b c"', '-n', "''", '"$v"', 'x*', '?', '!'])}) ${list()};; ${this.pick(['*', 'c|d', '"*"'])}) ${this.chance(0.5) ? list() : ''};; esac${status}`,
      () => `(${list()})${this.chance(0.3) ? ` ${this.pick(REDIRECTS)}` : ''}${status}`,
      () => `(exit ${this.pick(['0', '3', '255'])})${status}`,
      () => `${this.pick(['v', 'w'])}=$( ${list()})${status}`,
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
      () =>
        `exec ${this.pick(['./absent', './sub', './bad', './tool z', '"$PWD/tool"', '/bin/sh ./tool q'])}`,
      () => `PATH="$PWD/bin:$PATH"; exec ${this.pick(['tool y', 'absent'])}`,
      () => `e=${this.pick(['echo', 'sed', 'node'])}; PATH=/absent; exec $e t.cjs`,
      () => 'exec',
    ])();
  }
  script(end = true): { source: string; args: string[] } {
    const lines = Array.from({ length: 3 + this.below(5) }, () => this.statement(2));
    const last = end ? this.ending() : '';
    if (last) lines.push(last);
    const args = Array.from({ length: this.below(3) }, () => this.pick(ARGS));
    return { source: lines.join('\n'), args };
  }
}

/** Prints its arguments, all of stdin and `v`/`w`/`X` from its environment, exits 7. */
const CHILD =
  "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{const e=process.env;console.log(JSON.stringify([process.argv.slice(2),i,e.v,e.w,e.X]));process.exitCode=7})";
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
const INPUT = 'in\nput\n';
const FILES: Readonly<Record<string, [string, number]>> = {
  tool: ['#!/bin/sh\necho "tool:$0:$#:$1:$v"', 0o755],
  'bin/tool': ['#!/bin/sh\necho "bin:$0:$*"', 0o755],
  bad: ['#!/no/such/interpreter\n', 0o755],
  // Only a test operand: rifty does not check a file's execute bit (declared ceiling).
  plain: ['p', 0o644],
  't.cjs': [CHILD, 0o644],
};

const root = mkdtempSync(join(tmpdir(), 'rifty-sh-gen-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function fixture(name: string, source: string) {
  const cwd = join(root, name);
  const fs = new MemoryFsSync();
  const files = { ...FILES, 'test.sh': [`#!/bin/sh\n${source}\n`, 0o644] as [string, number] };
  mkdirSync(join(cwd, 'sub'), { recursive: true });
  fs.mkdirSync(join(cwd, 'sub'), { recursive: true });
  for (const [file, [text, mode]] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    fs.mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text, { mode });
    fs.writeFileSync(join(cwd, file), new TextEncoder().encode(text), mode);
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

function dash(cwd: string, args: readonly string[]) {
  const r = run(cwd, '/bin/dash', ['./test.sh', ...args], ENV);
  return [r.status, asRifty(r.stdout), asRifty(r.stderr)] as const;
}

function start(fs: MemoryFsSync, cwd: string, args: readonly string[]) {
  const stdout = capture();
  const stderr = capture();
  const end = runScriptFile('./test.sh', args, {
    cwd,
    env: ENV,
    fileSystem: fs,
    stdout,
    stderr,
  });
  return { end, stdout, stderr };
}

/** rifty's run; an `exec` handoff run by the real program on the untouched stdin, as the caller would. */
async function rifty(fs: MemoryFsSync, cwd: string, args: readonly string[]) {
  const { end, stdout, stderr } = start(fs, cwd, args);
  const ended = await end;
  if (ended.kind === 'exit') return [ended.code, stdout.text(), stderr.text()] as const;
  const r = run(ended.cwd, ended.file, ended.argv, { ...ended.env });
  return [r.status, stdout.text() + r.stdout, stderr.text() + r.stderr] as const;
}

const SEEDS = Array.from({ length: 48 }, (_, i) => i + 1);

describe.runIf(process.platform === 'linux')('generated sh files: executor against dash', () => {
  it('generates every command of the table', () => {
    expect(Object.keys(new Generator(random(0)).args).sort()).toEqual(Object.keys(COMMANDS).sort());
  });
  it.each(SEEDS)('seed %i', async (seed) => {
    const { source, args } = new Generator(random(seed)).script();
    const { cwd, fs } = fixture(`run-${seed}`, source);
    expect(await rifty(fs, cwd, args), `${source}\nargs ${JSON.stringify(args)}`).toEqual(
      dash(cwd, args),
    );
  });
});

/** Forms outside the tables, the name rifty refuses each by; `top`: an `exec` form of the script's own shell. */
function outside(g: Generator): [source: string, feature: string, top?: true] {
  return g.pick<() => [string, string, true?]>([
    () => [
      `${g.pick([...DASH_BUILTINS].filter((n) => !Object.hasOwn(COMMANDS, n)))} a`,
      'shell.script.builtin',
    ],
    () => {
      const op = g.pick(
        DASH_TEST.filter((o) => !TEST_UNARY.has(o) && !Object.hasOwn(TEST_BINARY, o)),
      );
      return [
        g.pick([`[ '${op}' a ]`, `[ a '${op}' b ]`, `test a '${op}' b`]),
        'shell.script.test',
      ];
    },
    () => [
      `echo a | sed ${g.sed(g.pick([...SED_SPECIAL].filter((c) => c !== '\n')))}`,
      'shell.script.sed',
    ],
    () => ['sed s/a/b/', 'shell.script.sed'],
    () => [
      `echo a ${g.pick(['0>/dev/null', '1</dev/null', '2</dev/null', '0>&1', '1>&0'])}`,
      'shell.script.fd',
    ],
    () => [`echo a ${g.pick(['>out', '>>out', '<in'])}`, 'shell.script.redirect'],
    () => [
      g.pick(['(exec node t.cjs)', 'v=$(exec node t.cjs)', 'exec node t.cjs | true']),
      'shell.script.exec',
    ],
    () => [`exec node t.cjs ${g.pick(REDIRECTS)}`, 'shell.script.exec', true],
    () => [`exec ${g.pick(Object.keys(COMMANDS))} a`, 'shell.script.exec', true],
    () => ['exec node --no-warnings t.cjs', 'child_process.sh.exec-node-option', true],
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

describe.runIf(process.platform === 'linux')(
  'generated sh files: refusals before any effect',
  () => {
    it.each(SEEDS)('seed %i', async (seed) => {
      const g = new Generator(random(1000 + seed));
      const { source, args } = g.script(false);
      const [form, feature, topOnly] = outside(g);
      const [place] = g.pick(PLACES.filter(([, top]) => top || !topOnly));
      const lines = source.split('\n');
      lines.splice(g.below(lines.length + 1), 0, place(form));
      const script = lines.join('\n');
      const { cwd, fs } = fixture(`refuse-${seed}`, script);
      const before = fs.readdirSync(cwd);
      const { end, stdout, stderr } = start(fs, cwd, args);
      await expect(end, script).rejects.toThrow(feature);
      expect([stdout.text(), stderr.text(), fs.readdirSync(cwd)], script).toEqual(['', '', before]);
    });
  },
);

describe.runIf(process.platform === 'linux')(
  'generated sh files: a program, when reached, refused before its effect',
  () => {
    it.each(SEEDS)('seed %i', async (seed) => {
      const g = new Generator(random(2000 + seed));
      const { source, args } = g.script(false);
      const programs = [...SHELL_RUN_PROGRAM_NAMES].filter(
        (n) => !Object.hasOwn(COMMANDS, n) && !DASH_BUILTINS.has(n),
      );
      const [form, feature] = g.pick<() => [string, string]>([
        () => [
          `${g.pick([...programs, './tool', 'node', '/bin/echo'])} a`,
          'shell.script.external-command',
        ],
        () => [`c=${g.pick(programs)}; $c a`, 'shell.script.external-command'],
        () => [
          `c=${g.pick([...DASH_BUILTINS].filter((n) => !Object.hasOwn(COMMANDS, n) && n !== '.'))}; $c a`,
          'shell.script.builtin',
        ],
        () => [
          `o='${g.pick(DASH_TEST.filter((o) => !Object.hasOwn(TEST_BINARY, o)))}'; [ a "$o" b ]`,
          'shell.script.test',
        ],
        () => ['o=-V; command $o echo', 'shell.script.command'],
      ])();
      // dash runs the file up to the form; rifty runs the whole file and refuses there.
      const { cwd, fs } = fixture(`reach-${seed}`, `${source}\n${form}`);
      writeFileSync(join(cwd, 'test.sh'), `#!/bin/sh\n${source}\n`);
      const oracle = dash(cwd, args);
      const { end, stdout, stderr } = start(fs, cwd, args);
      await expect(end, `${source}\n${form}`).rejects.toThrow(feature);
      expect([stdout.text(), stderr.text()], `${source}\n${form}`).toEqual([oracle[1], oracle[2]]);
    });
  },
);
