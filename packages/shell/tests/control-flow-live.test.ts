/**
 * Random programs of loops, lists, subshells, functions and `set` options, and lines of expansions,
 * functions, `eval`, `.` and `set -x`, as live bash 5 runs them typed and dash 0.5.12 by `sh -c`:
 * output, diagnostics and status. A seed names its programs again.
 */
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { random, written } from './_expansion-lines.ts';

const SEED = Number(process.env.RIFTY_TEST_SEED ?? 11);
const COUNT = Number(process.env.RIFTY_TEST_FUZZ ?? 150);
const ENV = { PATH: '/usr/bin:/bin', HOME: '/home/web', LC_ALL: 'C.UTF-8' };

const SIMPLE = [
  ...['true', 'false', 'echo $i$j', 'echo "$? $i"', 'echo "$x" $#', 'read v; echo "v=$v"'],
  ...['break', 'continue', 'break 2', 'continue 2', 'exit 3', 'exit', '(exit 2)', '! break'],
  ...['x=$(false)', 'x=$(echo $i; false; echo b)', 'echo $(false; echo c)', 'x=$(break; echo in)'],
  ...['[ "$i" = 1 ]', '[ "$j" = b ]', '[ -f f ]', '[ -f nope ]', '[ $i -gt 1 ] 2>/dev/null'],
  ...['set -e', 'set +e', 'set -o pipefail', 'set +o pipefail', 'set -u', 'echo "$NOPE"'],
  ...['X=1', 'export X=2', 'unset x', 'set -- p "q r"', 'set --', 'for a; do echo "$a"; done'],
  ...['echo z > nope/x', 'false | true', 'true | false', 'echo q | read x', 'command false'],
  ...['return 2', 'return', 'local x=5', 'x=6', 'eval "x=$i; false"', 'shift; echo $1'],
  ...['. ./s', '. ./s x || echo or', 'local -', 'local -; set -e', '! . ./s'],
  ...['x=$i false', 'nosuch 2>/dev/null', '{ false; } 2>/dev/null', '{ echo a; } > nope/x'],
];

/** The file `s`. */
const SOURCED = 'false; echo s; x=s; return 4\n';

function programs(seed: number, count: number): string[] {
  let state = seed;
  const below = (limit: number): number => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 8) % limit;
  };
  const pick = <T>(from: readonly T[]): T => from[below(from.length)]!;
  const command = (depth: number): string => {
    if (depth <= 0 || below(9) < 4) return pick(SIMPLE);
    const name = pick(['i', 'j']);
    const body = (): string => list(depth - 1);
    switch (below(10)) {
      case 0:
      case 1:
        return `for ${name} in ${pick(['1 2 3', 'a b', '$x', '"$@"', ''])}; do ${body()}; done`;
      case 2:
        // One write: bash's `printf` writes a line at a time, and `break` can close the pipe (141).
        return `cat h | while read ${name}; do ${body()}; done`;
      case 3:
        return `while read ${name}; do ${body()}; done < g`;
      // Counted in the condition: `continue` ends it too.
      case 4:
        return `${pick(['while [ "$n" != .... ] &&', 'until [ "$n" = .... ] || !'])} n=$n.; do ${body()}; done`;
      case 5:
        return `if ${body()}; then ${body()}; else ${body()}; fi`;
      case 6:
        return pick(['{', '(']) === '{' ? `{ ${body()}; }` : `( ${body()} )`;
      // Named by its depth: none calls itself.
      case 7:
      case 8:
        return `f${depth}() { ${body()}; }; ${pick(['', 'x=1 '])}f${depth} a "$i"`;
      default:
        return `{ ${body()}; } | cat`;
    }
  };
  const list = (depth: number): string => {
    let out = command(depth);
    for (let more = below(3); more > 0; more--)
      out += `${pick(['; ', '; ', '; ', ' && ', ' || '])}${pick(['', '', '', '! '])}${command(depth)}`;
    return out;
  };
  const options = ['', '', 'set -e; ', 'set -eu; ', 'set -eo pipefail; ', 'set -u; '];
  return Array.from({ length: count }, () => `${pick(options)}${list(3)}; echo "end $?"`);
}

// `! !` is no syntax to dash; bash forgets the `!` of a compound whose redirect fails.
const rows = programs(SEED, COUNT).map((line) =>
  line.replaceAll('! ! ', '! ').replaceAll('! { echo a; } >', '{ echo a; } >'),
);

/** `set -x` writes a control character as `$'\t'` since 5.3; functions.test.ts has it for CI's 5.2. */
const bash53 = !/version 5\.[012]\./u.test(
  spawnSync('/bin/bash', ['--version'], { encoding: 'utf8' }).stdout ?? '',
);
/** fixtures/<name>-lines.txt: its `## both` lines and that shell's own. */
function writtenLines(name: string, dash: boolean): string[] {
  const text = readFileSync(new URL(`../fixtures/${name}-lines.txt`, import.meta.url), 'utf8');
  const [, both, bash, posix, latest = ''] = text.split(/^## .*\n/mu);
  const lines = `${both}${dash ? posix : bash}${!dash && bash53 ? latest : ''}`.trim().split('\n');
  // `<<<` is bash's.
  return lines.filter((line) => !dash || !line.includes('<<<')).map((l) => l.replaceAll('⏎', '\n'));
}

/** Where a variable lives while a command runs, and what an error of a builtin ends. */
const FIXED = [
  'old=$IFS; IFS=,; IFS=$old; x="a b"; for i in $x; do echo "<$i>"; done',
  'set -u; old=$IFS; echo "[$old]"; export IFS; env | /usr/bin/grep -c ^IFS',
  'A=one B=$(env | /usr/bin/grep ^A=) env | /usr/bin/grep ^B=',
  'set -a; A=one B=$(env | /usr/bin/grep ^A=); echo "$B"',
  'A=one B=$(env | /usr/bin/grep ^A=); echo "[$B]"',
  'X=keep; X=temp read X < g; echo "$X"; REPLY=keep; REPLY=temp read REPLY < g; echo "$REPLY"',
  'X=keep; X=temp unset X; echo "[$X]"; X=keep; X=temp command unset X; echo "[$X]"',
  'X=keep; X=temp export X; echo "[$X]"; env | /usr/bin/grep ^X=',
  'X=keep; X=temp command export X; echo "[$X]"; env | /usr/bin/grep ^X=',
  'X=keep; X=temp set -- a; X=temp command :; echo "$1"; X=temp exit 3',
  'IFS=, read a b < g; echo "$a"; x="p,q"; set -- $x; echo $#',
  'command export a-b=x || echo recovered; command unset a-b || echo recovered; echo done',
  'command set -Z 2>/dev/null; echo $?; for i in 1 2; do command break; echo no; done',
  'command exit 3; echo no',
  'command -v source || echo fallback; command -v let || echo fallback',
  'set -- a b; IFS=,; x=$*; echo "$x"; x="$@"; echo "$x"; IFS=; x=$*; echo "$x"; x=$@; echo "$x"',
  'e=export; x="a b"; $e y=$x; echo "$y"; \\export z=$x; echo "$z"; export v=$x; echo "$v"',
  'A=one B=$(env | /usr/bin/grep ^A=) export B; echo "[$A][$B]"',
  'x="a b"; command -- export V=$x; echo "$V"',
  'unset HOME; HOME=$PWD/d; cd; [ ../d -ef . ]; echo $?; unset HOME; cd 2>/dev/null; echo $?',
];

interface Answer {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

async function live(path: string, argv0: string, line: string): Promise<Answer> {
  const cwd = mkdtempSync(join(tmpdir(), 'rifty-control-flow-'));
  try {
    writeFileSync(join(cwd, 'f'), 'x');
    writeFileSync(join(cwd, 'g'), '1\n2\n');
    writeFileSync(join(cwd, 'h'), '1\n2\n3\n');
    writeFileSync(join(cwd, 's'), SOURCED);
    mkdirSync(join(cwd, 'd'));
    symlinkSync('d', join(cwd, 'l'));
    const run = spawn(path, ['-c', line], { argv0, cwd, env: ENV, timeout: 10_000 });
    run.stdin.end();
    const text = { stdout: '', stderr: '' };
    for (const stream of ['stdout', 'stderr'] as const)
      run[stream].setEncoding('utf8').on('data', (chunk) => {
        text[stream] += chunk;
      });
    const [status] = await once(run, 'close');
    const stderr = text.stderr
      // bash 5.2 names a function's lines so.
      .replace(/^(?:bash|environment): line \d+: /gmu, 'bash: ')
      // rifty's names no shell, nor does its `cd`.
      .replace(/^(?:bash|sh: \d+): cd: /gmu, 'cd: ')
      .replace(/^bash: (.*?): command not found$/gmu, '$1: command not found')
      // A complaint of 5.2 about itself: a function defined anew while it runs.
      .replace(/^bash: pop_var_context: .*\n/gmu, '')
      // 5.2 says a directory given to `exec` twice, 5.3 once.
      .replace(
        /^(bash: (.*): Is a directory\n)bash: exec: \2: cannot execute: Is a directory\n/gmu,
        '$1',
      )
      // bash 5.2's words for it, CI's; rifty's are 5.3's.
      .replace(
        /: syntax error(?=: operand| in expr|: invalid arith)/gu,
        ': arithmetic syntax error',
      );
    return JSON.parse(JSON.stringify({ status, ...text, stderr }).replaceAll(cwd, '/w')) as Answer;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function own(dash: boolean, line: string): Promise<Answer> {
  const fileSystem = new MemoryFsSync();
  fileSystem.mkdirSync('/w', { recursive: true });
  const enc = new TextEncoder();
  fileSystem.writeFileSync('/w/f', enc.encode('x'));
  fileSystem.writeFileSync('/w/g', enc.encode('1\n2\n'));
  fileSystem.writeFileSync('/w/h', enc.encode('1\n2\n3\n'));
  fileSystem.writeFileSync('/w/s', enc.encode(SOURCED));
  fileSystem.mkdirSync('/w/d', { recursive: true });
  fileSystem.symlinkSync('d', '/w/l');
  const shell = new Shell({ cwd: '/w', env: ENV, fileSystem, ...(dash ? { shName: 'sh' } : {}) });
  const signal = AbortSignal.timeout(2000);
  const run = await shell.run(line, { stdin: { read: async () => null }, signal });
  return { status: run.exitCode, stdout: run.stdout, stderr: run.stderr };
}

const answers = (path: string, args: readonly string[], text: string): boolean =>
  (spawnSync(path, args, { encoding: 'utf8' }).stdout ?? '').includes(text);
const shells = [
  ['bash', '/bin/bash', answers('/bin/bash', ['--version'], 'version 5.')],
  ['dash', '/bin/dash', answers('/bin/dash', ['-c', 'echo ok'], 'ok')],
] as const;

/** Ubuntu 24.04's dash 0.5.12 has no `pipefail`; a newer build of it has, and rifty's `sh -c` too. */
const pipefail = answers('/bin/dash', ['-c', 'set -o pipefail; echo ok'], 'ok');

async function compare(dash: boolean, path: string, lines: readonly string[]): Promise<void> {
  const differ: unknown[] = [];
  const queue = [...lines];
  const worker = async (): Promise<void> => {
    for (let line = queue.pop(); line !== undefined; line = queue.pop()) {
      const [mine, theirs] = [await own(dash, line), await live(path, dash ? 'sh' : 'bash', line)];
      if (JSON.stringify(mine) !== JSON.stringify(theirs)) differ.push({ line, mine, theirs });
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  expect(differ).toEqual([]);
}

for (const [name, path, present] of shells)
  describe.runIf(process.platform === 'linux' && present)(`a line vs live ${name}`, () => {
    const dash = name === 'dash';
    const flow = rows.filter((line) => !dash || pipefail || !line.includes('pipefail'));
    it('written programs', () => compare(dash, path, FIXED), 60_000);
    it(`seed ${SEED}: ${COUNT} programs`, () => compare(dash, path, flow), 60_000);
    it('functions', () => compare(dash, path, writtenLines('function', dash)), 60_000);
    it('exec', () => compare(dash, path, writtenLines('exec', dash)), 60_000);
    it('expansions', () => compare(dash, path, written(dash)), 60_000);
    const lines = random(dash, SEED, COUNT);
    it(`seed ${SEED}: ${COUNT} random expansions`, () => compare(dash, path, lines), 60_000);
  });
