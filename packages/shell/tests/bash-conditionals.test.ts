/**
 * `[[ … ]]` and `OSTYPE` against bash 5.3.9, recorded (`fixtures/bash/conditionals/linux.json`, live
 * where the host's bash is that version: `_gnu-recorded.ts`). Each row runs three ways: typed at the
 * terminal, `bash -c`, a bash file. Refused and declared rows are pinned both ways: a fix reds them.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';
import { gnuRecorded } from './_gnu-recorded.ts';

interface Row {
  readonly stdout: string;
  readonly stderr: string;
  readonly status: number | null;
}
type Mode = 'line' | 'bash' | 'file';
const MODES: readonly Mode[] = ['line', 'bash', 'file'];
const ENV = { PATH: '/usr/bin:/bin', HOME: '/home/web', LC_ALL: 'C' };
const UTF8 = { LC_ALL: 'C.UTF-8' };

const reference = gnuRecorded<Row>('bash/conditionals');

/** bash's answer to `line` run as `bash -c` or as the file `s.sh`, in a directory holding `file`. */
function bash(line: string, mode: Mode, env: Record<string, string>): Row {
  const cwd = mkdtempSync(join(tmpdir(), 'bash-conditionals-'));
  try {
    writeFileSync(join(cwd, 'file'), '');
    if (mode === 'file') writeFileSync(join(cwd, 's.sh'), line);
    const args = mode === 'file' ? ['s.sh'] : ['-c', line];
    const r = spawnSync('bash', args, {
      argv0: 'bash',
      cwd,
      env: { ...ENV, ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { stdout: r.stdout, stderr: r.stderr, status: r.status };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

const context = (mode: Mode, env: Record<string, string>): string =>
  [mode === 'file' ? 'file' : '', ...Object.entries(env).map(([k, v]) => `${k}=${v}`)]
    .filter(Boolean)
    .join(' ');
const answer = (line: string, mode: Mode, env: Record<string, string> = {}): Row =>
  reference.row(line, () => bash(line, mode === 'line' ? 'bash' : mode, env), context(mode, env));

type Thrown = { readonly name: string; readonly feature?: string; readonly message?: string };
type Rifty = Row | { readonly thrown: Thrown };
async function rifty(
  line: string,
  mode: Mode,
  env: Record<string, string> = {},
  fileSystem = new MemoryFsSync(),
): Promise<Rifty> {
  fileSystem.loadFixture({ '/work/file': '', ...(mode === 'file' ? { '/work/s.sh': line } : {}) });
  const sh = new Shell({ cwd: '/work', fileSystem, env: { ...ENV, ...env } });
  const typed =
    mode === 'line'
      ? line
      : mode === 'file'
        ? 'bash s.sh'
        : `bash -c '${line.replaceAll("'", "'\\''")}'`;
  try {
    const { stdout, stderr, exitCode } = await sh.run(typed);
    return { stdout, stderr, status: exitCode };
  } catch (error) {
    const { name, feature, message } = error as Thrown;
    return { thrown: { name, feature, message } };
  }
}

/** As bash: the same answer; at the terminal a syntax error is thrown, in bash's words. */
function same(got: Rifty, bash: Row, mode: Mode): void {
  if (!('thrown' in got)) return void expect(plain(got, mode)).toEqual(plain(bash, mode));
  expect([mode, got.thrown.name, bash.status]).toEqual(['line', 'SyntaxError', 2]);
  expect(bash.stderr).toContain(got.thrown.message!.replace(/^shell: /u, ''));
}

/** A terminal names no line: `bash: x` for `bash -c`'s `bash: line 1: x` (fixture's plainStderr). */
const plain = (row: Row, mode: Mode): Row =>
  mode === 'line'
    ? { ...row, stderr: row.stderr.replace(/^bash: (?:-c: )?(?:line \d+: )?/gmu, '') }
    : row;

const AS_BASH = [
  // Operators, grouping, short circuit
  '[[ -d . ]] && echo d',
  '[[ -f file ]] && echo f; [[ -e nope ]]; echo $?',
  '[[ -n x ]]; echo $?; [[ -z x ]]; echo $?; [[ -n "" ]]; echo $?',
  '[[ x ]]; echo $?; [[ "" ]]; echo $?',
  'x=; [[ $x ]]; echo $?; [[ -z $x ]]; echo $?',
  'x="a b"; [[ $x == "a b" ]] && echo eq',
  'x="a b"; [[ -n $x ]] && echo nosplit',
  '[[ a < b ]] && echo lt; [[ b > a ]] && echo gt; [[ B < a ]] && echo Blt',
  '[[ 10 -lt 9 ]]; echo $?; [[ 10 < 9 ]]; echo $?',
  '[[ 1+1 -eq 2 ]] && echo arith',
  'x=3; [[ x -eq 3 ]] && echo name; [[ $x*2 -eq 6 ]] && echo mul',
  '[[ 010 -eq 8 ]] && echo octal; [[ 0x10 -eq 16 ]] && echo hex',
  '[[ abc -eq 0 ]]; echo $?',
  '[[ 1/0 -eq 1 ]]; echo $?',
  '[[ ! -e nope ]] && echo notexists',
  '[[ ! ! -d . ]] && echo dbl',
  '[[ -d . && -f file ]] && echo both',
  '[[ -d nope || -f file ]] && echo either',
  '[[ -d nope || -f nope && -d . ]]; echo $?',
  '[[ ( -d nope || -f file ) && -d . ]]; echo $?',
  '[[ ! ( -d nope ) ]]; echo $?',
  '[[ ! -d nope && -d . ]]; echo $?',
  '[[ x && $(echo side >&2) ]]; echo $?',
  '[[ "" && $(echo side >&2) ]]; echo $?',
  '[[ x || $(echo side >&2) ]]; echo $?',
  '[[ -o errexit ]]; echo $?; set -e; [[ -o errexit ]]; echo $?',
  '[[ -o nounset ]]; echo $?; [[ -o pipefail ]]; echo $?; [[ -o braceexpand ]]; echo $?',
  '[[ -o nosuch ]]; echo $?',
  '[[ -o monitor ]]; echo $?; [[ -o emacs ]]; echo $?; [[ -o posix ]]; echo $?',
  '[[ -o history ]]; echo $?; [[ -o privileged ]]; echo $?; [[ -o hashall ]]; echo $?',
  'set -f; [[ -o noglob ]]; echo $?; set -a; [[ -o allexport ]]; echo $?',
  '[[ -v HOME ]] && echo home; [[ -v NOPE ]]; echo $?',
  'x=; [[ -v x ]] && echo set-empty',
  'unset x; [[ -v x ]]; echo $?',
  'x=1; [[ -v x ]] && [[ ! -v y ]] && echo vv',
  '[[ -v 1 ]]; echo $?; set -- a; [[ -v 1 ]]; echo $?',
  '[[ -v 0 ]]; echo $?; [[ -v 1a ]]; echo $?; [[ -v a- ]]; echo $?; [[ -v "" ]]; echo $?',
  '[[ -v @ ]]; echo $?; [[ -v "#" ]]; echo $?; set -- a; [[ -v "*" ]]; echo $?',
  '[[ -v "?" ]]; echo $?; [[ -v - ]]; echo $?',
  'p=OSTYPE; [[ -v $p ]]; echo $?; p=HOME; [[ -v "$p" ]]; echo $?',
  '[[ -t 0 ]]; echo $?; [[ -t 1 ]]; echo $?',
  '[[ -s file ]]; echo $?; echo x > g; [[ -s g ]]; echo $?',
  '[[ file -nt nope ]]; echo $?; [[ nope -ot file ]]; echo $?',
  '[[ file -ef file ]]; echo $?; [[ file -ef . ]]; echo $?',
  '[[ -r file && -w file ]] && echo rw',
  '[[ -x file ]]; echo $?',
  '[[ -h file ]]; echo $?; [[ -L file ]]; echo $?',
  '[[ -a file ]] && echo a',
  '[[ -e /dev/null ]]; echo $?; [[ -c /dev/null ]]; echo $?',
  // -R: nothing here is a nameref (declare -n and local -n are refused); -N on no file
  '[[ -R x ]]; echo $?; x=1; [[ -R x ]]; echo $?; [[ -R "" ]]; echo $?',
  'test -R x; echo $?; [ -R HOME ]; echo $?',
  '[[ -N nope ]]; echo $?; test -N nope; echo $?',
  // As a command among others
  'if [[ -d . ]]; then echo yes; else echo no; fi',
  'while [[ $i != xxx ]]; do i+=x; done; echo $i',
  'until [[ ${#i} -ge 3 ]]; do i+=y; done; echo $i',
  'f() { [[ $1 == a ]]; }; f a && echo A; f b || echo B',
  '[[ -d . ]] | { read -r x; echo "[$x]"; }; echo $?',
  '[[ -d . ]] > out; echo $?; read -r x < out; echo "[$x]"',
  '! [[ -d . ]]; echo $?',
  '[[ -d . ]]&&echo tight',
  '[[ -d .\n]] && echo nl',
  '[[\n-d .\n]] && echo nl2',
  '[[ -d . &&\n-f file ]] && echo cont',
  'x=[[; echo $x',
  'echo [[ x ]]',
  'echo [[; echo "[["',
  '[[ -d . ]] && { echo grp; }',
  '( [[ -d . ]] && echo sub )',
  'x=$( [[ -d . ]] && echo inside ); echo $x',
  'case x in x) [[ -d . ]] && echo incase;; esac',
  'for i in 1 2; do [[ $i == 2 ]] && echo two; done',
  'eval "[[ -d . ]]" && echo ev',
  'if [[ -d . ]] then echo x; fi',
  '[[ -d . ]] ; [[ -f nope ]] ; echo $?',
  // Operands as bash expands them
  '[[ $undefined == "" ]] && echo empty',
  '[[ ~ == $HOME ]] && echo tilde',
  '[[ ~/x == $HOME/x ]] && echo tildepath',
  'x=*; [[ $x == "*" ]] && echo star',
  '[[ * == "*" ]] && echo noglob',
  ': > a.js; [[ -f *.js ]]; echo $?',
  '[[ $(echo a b) == "a b" ]] && echo sub',
  '[[ `echo x` == x ]] && echo bq',
  '[[ $((1+1)) == 2 ]] && echo ar',
  '[[ {a,b} == "{a,b}" ]] && echo nobrace',
  'a=1; [[ $a -eq 1 ]] && [[ $a == 1 ]] && echo twice',
  '[[ 2 -gt 1 ]] && [[ 1 -ge 1 ]] && [[ 1 -le 1 ]] && [[ 1 -ne 2 ]] && echo numops',
  '[[ -5 -lt 3 ]] && echo neg',
  '[[ " 3 " -eq 3 ]] && echo spaced',
  '[[ 9223372036854775807 -gt 0 ]] && echo big',
  'x=yes; [[ $x = y* ]] && echo single-eq',
  '[[ a != b ]] && echo ne',
  '[[ -z "$(true)" ]] && echo emptysub',
  'IFS=:; x="a:b"; [[ $x == a:b ]] && echo ifs',
  '[[ "$*" == "" ]] && echo star-empty',
  'set -- a "b c"; [[ $@ == "a b c" ]] && echo at; [[ $* == "a b c" ]] && echo st',
  'set -- a b; [[ $# -eq 2 ]] && echo two',
  '[[ -n $1 ]]; echo $?',
  // One test's error is its own status: the rest goes on
  '[[ 1/0 -eq 1 || a ]]; echo $?; [[ ! 1/0 -eq 1 ]]; echo $?; [[ 1/0 -eq 1 && a ]]; echo $?',
  '[[ "x y" -eq 1 || b ]]; echo $?; [[ 08 -eq 8 || 1 -eq 1 ]]; echo $?',
  '[[ -t x ]]; echo $?; [[ -t "" ]]; echo $?; [[ ! -t x ]]; echo $?; [[ -t x || a ]]; echo $?',
  '[[ ! ! -t x ]]; echo $?; [[ ! ! ! -t x ]]; echo $?; [[ ! ( ! -t x ) ]]; echo $?',
  '[[ -t x && a ]]; echo $?; [[ a && -t x ]]; echo $?',
  "p='PPID=2'; [[ $p -eq 2 || a ]]; echo $?; [[ $p -eq 2 ]]; echo $?",
  'set -e; [[ -t x ]]; echo leaked',
  "p='PPID=2'; set -e; [[ $p -eq 2 ]] || echo on; echo leaked",
  "p='PPID=2'; set -e; if [[ $p -eq 2 ]]; then :; fi; echo leaked",
  'set -u; [[ 1 -eq a#b ]]; echo $?; [[ ++a#b -eq 1 ]]; echo $? ${a-unset}',
  '[[ "a [0]" -eq 0 ]]; echo $?; (( ++a [0] )); echo $? ${a-unset}',
  'x=my_; my_PPID=1; [[ ${x}PPID -eq 1 ]]; echo $?; x=_x; PPID_x=1; [[ PPID$x -eq 1 ]]; echo $?',
  // The line of an error, and `$LINENO`: where the whole condition ends
  '[[ a &&\n-t x ]]; echo $?',
  '[[ (\n-t x\n)\n]]',
  '[[\n\n1/0 -eq 1 ]]',
  '[[ $LINENO -eq 2 &&\n$LINENO -eq 2 ]]; echo $? $LINENO',
  // `~` after the `=` of what reads as an assignment
  '[[ x=~ == x=$HOME ]]; echo $?; [[ x=$HOME == x=~ ]]; echo $?; [[ a:~ == a:$HOME ]]; echo $?',
  '[[ x=a:~/b == x=a:$HOME/b ]]; echo $?; [[ --p=~ == --p=$HOME ]]; echo $?',
  '[[ a == \\\n a ]]; echo $?',
  '[[ -v PATH-x ]]; echo $?; [[ -v PPID-x ]]; echo $?',
  "[[ -v 'a[0' ]]; echo $?; [[ -v 'a[]' ]]; echo $?; p='a[0]x'; [[ -v $p ]]; echo $?",
  "set -- a; [[ -v ' 1' ]]; echo $?; [[ -v +1 ]]; echo $?; [[ -v ' 2' ]]; echo $?; [[ -v -1 ]]; echo $?",
  '[[ 36#PPID -eq 1199461 ]]; echo $?',
  // What `unset` took is unset, not missing
  'unset BASH_VERSION SHLVL; [[ -v BASH_VERSION || -v SHLVL ]]; echo $?',
  'TERM=x; unset TERM; [[ -v TERM ]]; echo $?; ( [[ -v TERM ]]; echo $? )',
  'unset GROUPS; GROUPS=3; n=GROUPS; [[ n -eq 3 ]]; echo $? $((n + 1))',
  'OPTERR=0; [[ OPTERR -eq 0 ]]; echo $?',
  'f() { local OPTIND TERM; [[ -v OPTIND || -v TERM ]]; echo $?; }; f',
  'f() { local OPTERR; g; }; g() { [[ OPTERR -eq 0 ]]; echo $? $((OPTERR)); }; f',
  'f() { local OPTERR=2; unset OPTERR; [[ $OPTERR -eq 0 ]]; echo $?; }; f',
  '[[ 64#a@PPID -eq 0 ]]; echo $?; [[ "0(a)" == $?(a) ]]; echo $?',
  // Patterns: globs, classes, quoting, extended globs
  '[[ abc == a* ]] && echo 1; [[ abc == a? ]]; echo $?',
  '[[ abc == "a*" ]]; echo $?; [[ "a*" == "a*" ]] && echo lit',
  'p="a*"; [[ abc == $p ]] && echo glob; [[ abc == "$p" ]]; echo $?',
  "[[ abc == 'a'* ]] && echo q1; [[ abc == a'*' ]]; echo $?",
  '[[ ab == [!x]b ]] && echo neg; [[ ab == [^x]b ]] && echo neg2',
  '[[ "a]" == a] ]] && echo br',
  '[[ a == [ ]]; echo $?',
  '[[ "a\\b" == a\\\\b ]] && echo bs',
  'b="a\\\\b"; [[ "a\\b" == $b ]]; echo $?',
  '[[ a.b == a\\.b ]] && echo esc',
  '[[ abcbcd == a+(b|c)@(d|e) ]] && echo ext1',
  '[[ abc != !(a*) ]] && echo ext2',
  '[[ foobar == @(bar|foo)?(x)*(ba|r) ]] && echo ext3',
  '[[ x == !(y) ]] && echo ext4; [[ y == !(y) ]]; echo $?',
  '[[ "" == *(a) ]] && echo ext5',
  '[[ aaa == +(a) ]] && echo ext6; [[ "" == +(a) ]]; echo $?',
  '[[ ab == ?(a)b ]] && echo ext7; [[ b == ?(a)b ]] && echo ext8',
  '[[ abab == *(ab) ]] && echo ext9',
  '[[ foo.js == *.@(js|ts) ]] && echo ext10',
  '[[ foo.jsx == *.@(js|ts) ]]; echo $?',
  '[[ a == @(a|) ]] && echo ext11',
  '[[ ab == !(*b) ]]; echo $?',
  '[[ abc == @(a|ab)c ]] && echo ext12',
  '[[ ab == @(a)@(b) ]]; echo $?; [[ abc == *@(b)* ]]; echo $?',
  '[[ "" == !() ]]; echo $?; [[ a == !() ]]; echo $?',
  '[[ abc == a!(x)c ]]; echo $?; [[ axc == a!(x)c ]]; echo $?',
  '[[ a.b == !(*.*) ]]; echo $?; [[ x == +(!(y)) ]]; echo $?',
  '[[ abab == +(a|ab|b) ]]; echo $?',
  '[[ a == @(a|b\\)) ]]; echo $?; [[ "a)" == @(a\\)) ]]; echo $?',
  '[[ a == @("a"|b) ]]; echo $?; [[ "*" == @(\\*) ]]; echo $?; [[ x == @(\\*) ]]; echo $?',
  "p='+(a|b)'; [[ ab == $p ]]; echo $?; p='!(a)'; [[ b == $p ]]; echo $?",
  // A quoted `+` or `@` opens no group, whatever follows it
  "g='(a)'; [[ '+(a)' == '+'$g ]]; echo $?; [[ a == '@'$g ]]; echo $?; [[ a == @$g ]]; echo $?",
  '[[ aa == @("+"(a)|c) ]]; echo $?; [[ "@(a)" == @(\\@(a)|c) ]]; echo $?',
  '[[ a == @\\\n(a|b) ]]; echo $?',
  '[[ a == @(a|(b)) ]]; echo $?; [[ "(b)" == @(a|(b)) ]]; echo $?; [[ "a)" == @(a|(b)) ]]; echo $?',
  '[[ "(a)x" == @((a)x|y) ]]; echo $?; [[ "a(b)c" == @(a(b)c|d) ]]; echo $?',
  "p='@(a|[)])'; [[ ')' == $p ]]; echo $?; p='@([|]|b)'; [[ '|' == $p ]]; echo $?",
  'x=\'@(a|b)\'; [[ a == $x ]]; echo $?; [[ a == "$x" ]]; echo $?; [[ \'@(a|b)\' == "$x" ]]; echo $?',
  '[[ "[a" == [@(a|b) ]]; echo $?; [[ "a b" == @(a b|c) ]]; echo $?',
  '[[ abc == *B* ]]; echo $?',
  '[[ $x == "" ]] && echo unset-eq',
  '[[ "a b" == a\\ b ]] && echo spaceesc',
  '[[ ab == a"b" ]] && echo quotedpart',
  'x="[ab]"; [[ a == $x ]] && echo var-class; [[ a == "$x" ]]; echo $?',
  '[[ a == * ]] && echo any',
  '[[ .hidden == * ]] && echo dot',
  '[[ a/b == a*b ]] && echo slash',
  '[[ --x == --* ]] && echo dashes',
  '[[ abc == a*c && abd != a*c ]] && echo both',
  'for f in a.js b.ts c.md; do [[ $f == *.@(js|ts) ]] && echo $f; done',
  '[[ $HOME == /* ]] && echo abs',
  '[[ x == ~ ]]; echo $?',
  '[[ a == @(a|b|c|d|e|f|g|h) ]] && echo many',
  '[[ aaaaaaaaaaaaaaaaaaaaaaaaaaaaab == *(a|aa)c ]]; echo $?',
  '[[ ab == [a-]b ]] && echo r1',
  '[[ ] == [\\]] ]] && echo r2',
  // OSTYPE
  'echo $OSTYPE',
  '[[ $OSTYPE == linux* ]] && echo linux',
  'case $OSTYPE in linux*) echo L;; darwin*) echo D;; esac',
  'OSTYPE=x; echo $OSTYPE',
  'unset OSTYPE; echo "[$OSTYPE]"',
  'sh -c \'echo "[${OSTYPE-unset}]"\'',
  'bash -c "echo \\$OSTYPE"',
  'echo ${#OSTYPE}',
  // set -e, -u, -x, pipefail
  'set -e; [[ no = yes ]]; echo leaked',
  'set -e; if [[ -f missing ]]; then echo missing; fi; echo kept',
  'set -e; [[ -f missing ]] || echo or; echo kept',
  'set -e; ! [[ -d . ]]; echo kept',
  'set -e; f() { [[ $1 ]]; }; f ""; echo leaked',
  'set -u; [[ -v nope ]]; echo $?',
  'set -u; [[ $nope == x ]]; echo $?',
  'set -u; [[ -n ${nope-} ]]; echo $?',
  'set -x; [[ "${a:-x}" == x* && ! -v nope ]] && echo yes',
  'set -x; [[ a == "*" ]]',
  'set -x; [[ -d . ]]',
  'set -x; [[ a < b ]]',
  'set -x; x="a b"; [[ $x == "a b" ]]',
  'set -x; [[ 1 -eq 1 ]]',
  'set -x; [[ ! ( a ) ]]; [[ ! ( ! a ) ]]; [[ ! ! a ]]; [[ ! ( a && "" ) ]]',
  `set -x; [[ a == '!"#$%&()*+,-./:;<=>?@[]^_{|}~' ]]`,
  'set -x; p=\'\\a\\(\'; [[ a == $p ]]; [[ a == "$p" ]]',
  "set -x; g='(a)'; [[ a == '@b+'$g ]]; [[ a == '@'b ]]; [[ a == @('+'(a)|'@'c) ]]",
  'set -o pipefail; [[ -d nope ]] | :; echo $?',
];
/** The terminal never exits: its EXIT trap waits for that. */
const NOT_TYPED = ['trap "[[ -d . ]] && echo trapped" EXIT; :'];
const AS_BASH_UTF8 = [
  '[[ é == ? ]]; echo $?',
  '[[ é == ?? ]]; echo $?',
  '[[ é == [[:alpha:]] ]]; echo $?',
  '[[ Ä == [[:upper:]] ]]; echo $?',
  '[[ ñé == +(?) ]]; echo $?',
];

type Refusal = readonly [line: string, feature: string];
/** Refused by name before the line's first command. */
const REFUSED: readonly Refusal[] = [
  ['[[ a =~ a ]] && echo match', 'shell.conditional-regex'],
  ['if false; then [[ a =~ (a) ]]; fi', 'shell.conditional-regex'],
  ['x=(a); [[ -v "x[0]" ]]; echo $?', 'shell.array'],
  ['[[ -v x[0] ]]; echo $?', 'shell.array'],
  ["i=1; [[ -v x[$i] ]]; [[ -v 'x[1]' ]]; echo $?", 'shell.array'],
  ['[[ x[0] -eq 1 ]]; echo $?', 'shell.array'],
  ['[[ -v BASH_VERSINFO ]]; echo $?', 'shell.array'],
  ['[[ BASH_VERSINFO -eq 0 ]]; echo $?', 'shell.array'],
  ['[[ -v PPID ]]; echo $?', 'shell.special-parameter'],
  ['[[ 1 -eq PPID ]]; echo $?', 'shell.special-parameter'],
  ['[[ -v "x"[0] ]]; echo $?', 'shell.array'],
  ['[[ 1 -eq x"[0]" ]]; echo $?', 'shell.array'],
  ['[[ P"PID" -eq 1 ]]; echo $?', 'shell.special-parameter'],
];
/**
 * A name bash keeps itself, in an expression after an assignment or an `unset` bash does not take:
 * it answers from a value rifty has not, rifty refuses by name. A value of bash's reds these rows.
 */
const KEPT_IN_SUMS = [
  ...['BASH_LINENO', 'BASH_MONOSECONDS', 'BASH_VERSINFO', 'GROUPS'].flatMap((name) => [
    `f() { (( ${name} > 0 )); echo $?; }; ${name}=3 f`,
    `f() { echo $(( $${name} > 0 )); }; ${name}=3 f`,
  ]),
  'BASH_VERSINFO=3; unset BASH_VERSINFO; echo $(( $BASH_VERSINFO > 0 ))',
  'f() { local GROUPS=3; unset GROUPS; (( GROUPS > 0 )); echo $?; }; f',
  'f() { local GROUPS=3; unset GROUPS; echo $(( $GROUPS > 0 )); }; f',
  'f() { unset GROUPS; (( GROUPS > 0 )); echo $?; }; GROUPS=3 f',
  'f() { unset GROUPS; echo $(( $GROUPS > 0 )); }; GROUPS=3 f',
];
/** Known only when it is reached. */
const REACHED: readonly Refusal[] = [
  ['[[ -N file ]]; echo $?', 'shell.test'],
  ["p='x[0]'; [[ -v $p ]]; echo $?", 'shell.test'],
  ["p='@(x'; [[ '@(x' == $p ]]; echo $?", 'shell.pattern'],
  ["p='*(a'; [[ aa == $p ]]; echo $?", 'shell.pattern'],
  // Computed names bash keeps: refused as the literal spelling is, never "unset", never 0.
  ...'PPID UID EUID HOSTNAME BASHPID PIPESTATUS SHELLOPTS BASHOPTS TERM SHELL OPTERR HISTCMD COMP_WORDBREAKS BASH_MONOSECONDS BASH_LOADABLES_PATH'
    .split(' ')
    .map((name) => [`p=${name}; [[ -v "$p" ]]; echo $?`, 'shell.special-parameter'] as const),
  ['p=BASH_VERSINFO; [[ -v $p ]]; echo $?', 'shell.array'],
  ['p=GROUPS; [[ $p -eq 0 ]]; echo $?', 'shell.special-parameter'],
  ['p=OPTERR; [[ $p -eq 0 ]]; echo $?', 'shell.special-parameter'],
  ["p='++x[0]'; [[ $p -eq 1 ]]; echo $?", 'shell.array'],
  ['[[ $OPTERR -eq 0 ]]; echo $?', 'shell.special-parameter'],
  ['[[ 1 -lt "${OPTERR}" ]]; echo $?', 'shell.special-parameter'],
  // `unset` takes none of these from bash.
  ...'SHELLOPTS BASHOPTS PIPESTATUS UID'
    .split(' ')
    .map(
      (name) =>
        [`unset ${name}; p=${name}; [[ -v $p ]]; echo $?`, 'shell.special-parameter'] as const,
    ),
  ['p=BASH_VERSINFO; [[ p -eq 0 ]]; echo $?', 'shell.special-parameter'],
];

/** bash's syntax error, status 2 and nothing run, in rifty's general words: compat «Bash [[ … ]]». */
const SYNTAX = [
  '[[ ]]',
  '[[ -d ]]',
  '[[ a b ]]',
  '[[ a == ]]',
  '[[ ( a ]]',
  '[[ -d . ]',
  '[[ a -foo b ]]',
  '[[ a && ]]',
  'echo before; [[ ( ]]',
  '[[ x == @(x ]]; echo $?',
  '[[ a == a|b ]]; echo $?',
  '[[ a == (a) ]]; echo $?',
  // `]]` is no operand, a word alone does not end its line, `#` starts a comment, `2>` is a redirect
  '[[ -n ]] ]]; echo $?',
  '[[ x == ]] ]]; echo $?',
  '[[ x < ]] ]]; echo $?',
  '[[ a\n]]; echo $?',
  '[[ a\n&& b ]]; echo $?',
  '[[ (\na\n) ]]; echo $?',
  "[[ '#a' == #a ]]; echo $?",
  '[[ a 2> b ]]; echo $?',
  // A group opens at an unquoted `?*+@!` only; `[` hides no parenthesis
  "[[ '@(a)' == \\@(a) ]]; echo $?",
  "[[ 'a)b' == *[)]* ]]; echo $?",
  "[[ '+(' == [+(]* ]]; echo $?",
];

/** Without a UTF-8 locale bash matches bytes, rifty characters (so does its `case`): compat. */
const C_LOCALE: readonly (readonly [line: string, rifty: string])[] = [
  ['[[ é == ? ]]; echo $?', '0\n'],
  ['[[ é == ?? ]]; echo $?', '1\n'],
  ['[[ é == [[:alpha:]] ]]; echo $?', '0\n'],
  ['[[ Ä == [[:upper:]] ]]; echo $?', '0\n'],
  ['case é in ?) echo one;; ??) echo two;; esac', 'one\n'],
];

/**
 * bash 5.3.9's own slip where a `*` stands right before a group: the group is not tried on the empty
 * rest of the text, and `*!(…)` at the text's end is a match whatever follows.
 */
const STAR_NOT: readonly (readonly [line: string, rifty: string])[] = [
  ["[[ c == c*!(a)b ]]; echo $?; [[ '' == *!() ]]; echo $?", '1\n1\n'],
  ['[[ a == *!(a) ]]; echo $?; [[ a == *@(b|) ]]; echo $?', '0\n0\n'],
];

describe(`[[ … ]] and OSTYPE as ${reference.named}`, () => {
  for (const mode of MODES) {
    it.each(mode === 'line' ? AS_BASH : [...AS_BASH, ...NOT_TYPED])(`${mode}: %s`, async (line) => {
      same(await rifty(line, mode), answer(line, mode), mode);
    });
    it.each(AS_BASH_UTF8)(`${mode}, C.UTF-8: %s`, async (line) => {
      same(await rifty(line, mode, UTF8), answer(line, mode, UTF8), mode);
    });
    it(`${mode}: an inherited OSTYPE stays`, async () => {
      const env = { OSTYPE: 'custom' };
      const line = 'echo $OSTYPE; sh -c \'echo "[${OSTYPE-unset}]"\'';
      same(await rifty(line, mode, env), answer(line, mode, env), mode);
    });

    it(`${mode}: -o answers for the options SHELLOPTS names`, async () => {
      const env = { SHELLOPTS: 'privileged:emacs' };
      const line =
        'for o in privileged emacs hashall history; do [[ -o $o ]]; echo $?; [ -o $o ]; echo $?; done';
      // A terminal is the shell itself: it inherits no options.
      if (mode !== 'line') same(await rifty(line, mode, env), answer(line, mode, env), mode);
      else same(await rifty(line, mode), answer(line, mode), mode);
    });

    /** At the terminal a refusal is thrown, in a program it is told. */
    const refused = (got: Rifty, feature: string): void => {
      expect('thrown' in got).toBe(mode === 'line');
      if ('thrown' in got)
        expect(got.thrown).toMatchObject({ name: 'NotImplementedError', feature });
      else {
        expect(got.stderr).toContain(`Not implemented: ${feature} `);
        expect(got.status).toBe(1);
      }
    };
    it.each(REFUSED)(`${mode}: %s is refused by name (%s), nothing run`, async (line, feature) => {
      expect(answer(line, mode).status).toBe(0);
      const fileSystem = new MemoryFsSync();
      const got = await rifty(`echo ran; echo ran > made; ${line}`, mode, {}, fileSystem);
      refused(got, feature);
      if (!('thrown' in got)) expect(got.stdout).toBe('');
      expect(fileSystem.existsSync('/work/made')).toBe(false);
    });
    it.each(REACHED)(`${mode}: %s is refused by name (%s)`, async (line, feature) => {
      expect(answer(line, mode).status).toBe(0);
      refused(await rifty(line, mode), feature);
    });

    it.each(KEPT_IN_SUMS)(`${mode}: %s is refused by name (declared)`, async (line) => {
      // bash's own answer, beside: a wrong number here would differ from it.
      expect(answer(line, mode).stderr + answer(line, mode).stdout).not.toBe('');
      const array = mode !== 'line' && line.includes('BASH_VERSINFO');
      refused(await rifty(line, mode), array ? 'shell.array' : 'shell.special-parameter');
    });

    it.each(SYNTAX)(`${mode}: %s is a syntax error in rifty's words`, async (line) => {
      const bash = answer(line, mode);
      expect([bash.status, bash.stdout]).toEqual([2, '']);
      const got = await rifty(line, mode);
      expect('thrown' in got).toBe(mode === 'line');
      const words = /syntax error(?: near unexpected token|: unexpected end of file)/u;
      if ('thrown' in got) {
        expect(got.thrown.name).toBe('SyntaxError');
        expect(got.thrown.message).toMatch(words);
      } else {
        expect([got.status, got.stdout]).toEqual([2, '']);
        expect(got.stderr).toMatch(words);
        expect(got.stderr).not.toBe(bash.stderr);
      }
    });

    it.each(STAR_NOT)(`${mode}: %s (declared)`, async (line, own) => {
      expect(answer(line, mode).stdout).toBe(own === '0\n0\n' ? '1\n1\n' : '0\n0\n');
      expect(await rifty(line, mode)).toEqual({ stdout: own, stderr: '', status: 0 });
    });

    it.each(C_LOCALE)(`${mode}, C locale: %s (declared)`, async (line, own) => {
      const bash = answer(line, mode);
      expect(bash.stdout).not.toBe(own);
      expect(await rifty(line, mode)).toEqual({ stdout: own, stderr: '', status: 0 });
    });
  }
});

/** `bash --norc -i` at a terminal holds them, `bash -c` only the first four. */
it.each(
  'BASH BASH_VERSION OPTIND SHLVL COLUMNS HISTFILE HISTFILESIZE HISTSIZE LINES MAILCHECK PS1 PS2'.split(
    ' ',
  ),
)('a terminal refuses -v %s: bash holds it, rifty does not there', async (name) => {
  const sh = new Shell({ fileSystem: new MemoryFsSync(), env: ENV });
  await expect(sh.run(`[[ -v ${name} ]]`)).rejects.toMatchObject({
    feature: 'shell.special-parameter',
  });
  expect(await sh.run(`${name}=x; [[ -v ${name} ]]`)).toMatchObject({ exitCode: 0 });
  expect(await sh.run(`unset ${name}; [[ -v ${name} ]]`)).toMatchObject({ exitCode: 1 });
});

it('BASH_LINENO in an expression: 0 at the top, refused in a function and a sourced file', async () => {
  const fileSystem = new MemoryFsSync();
  fileSystem.loadFixture({ '/work/l.sh': 'n=BASH_LINENO; [[ n -gt 0 ]]' });
  const sh = new Shell({ cwd: '/work', fileSystem, env: ENV });
  expect(await sh.run('n=BASH_LINENO; [[ n -eq 0 ]]; RANDOM=BASH_LINENO')).toMatchObject({
    exitCode: 0,
  });
  await expect(sh.run('[[ -v $n ]]')).rejects.toMatchObject({ feature: 'shell.special-parameter' });
  for (const line of ['f() { [[ n -gt 0 ]]; }; f', '. ./l.sh'])
    await expect(sh.run(line)).rejects.toMatchObject({ feature: 'shell.special-parameter' });
});

/** What `bash --norc -i` holds and a terminal here does not. */
const MISSING =
  'BASH BASHPID BASH_SUBSHELL BASH_VERSION COLUMNS GROUPS HISTCMD HISTFILE HISTFILESIZE HISTSIZE HOSTNAME HOSTTYPE LINES MACHTYPE MAILCHECK OPTIND PIPESTATUS PPID PS1 PS2 SHELL SHLVL TERM UID'.split(
    ' ',
  );
it.each(MISSING)(
  'a terminal refuses %s in an arithmetic operand: it would count as 0',
  async (n) => {
    const sh = new Shell({ fileSystem: new MemoryFsSync(), env: ENV });
    const read = [`$${n}`, `"$${n}"`, `\${${n}%%.*}`, `\${${n}:0:1}`, `\${${n}/.*}`, `\${#${n}}`];
    for (const line of [...read.map((each) => `[[ ${each} -gt 0 ]]`), `[[ 1+$${n} -eq 1 ]]`])
      await expect(sh.run(line), line).rejects.toMatchObject({
        feature: 'shell.special-parameter',
      });
    // As text it is empty, declared; given a value or unset by the line it is the line's own.
    const own = `{ [[ -z $${n} && $${n} == "" ]] && echo empty; }`;
    expect(await sh.run(own)).toMatchObject({ stdout: 'empty\n', exitCode: 0 });
  },
);
it('a name unset by the line is 0 in an operand, a given one its value', async () => {
  const sh = new Shell({ fileSystem: new MemoryFsSync(), env: ENV });
  const line = 'BASH_VERSION=4.2; [[ ${BASH_VERSION%%.*} -eq 4 ]]; echo $?; unset BASH_VERSION';
  expect(await sh.run(`${line}; [[ $BASH_VERSION -eq 0 ]]; echo $?`)).toMatchObject({
    stdout: '0\n0\n',
  });
});

/** backlog/shell/bash-line-differences: a fix reds them. An interactive bash, 120 columns: 1, 1. */
it.each(['[[ ${COLUMNS:-80} -lt 100 ]]', '[[ $((${BASH_VERSION%%.*})) -lt 4 ]]'])(
  'a terminal answers %s from the empty name (declared)',
  async (line) => {
    const sh = new Shell({ fileSystem: new MemoryFsSync(), env: ENV });
    expect(await sh.run(line, { cols: 120, rows: 40 })).toMatchObject({ stderr: '', exitCode: 0 });
  },
);

describe('a name bash keeps itself, in an expression no one reaches', () => {
  const lib = 'echo x > top\nok() { echo ok; }\nneed() { (( BASH_VERSINFO >= 4 )) || return 1; }\n';
  const shell = (): Shell => {
    const fileSystem = new MemoryFsSync();
    fileSystem.loadFixture({ '/work/lib.sh': lib });
    return new Shell({ cwd: '/work', fileSystem, env: ENV });
  };
  it.each([
    ['. ./lib.sh; ok', 'ok\n', 'need'],
    ['if false; then (( BASH_VERSINFO >= 4 )); fi; echo on', 'on\n', '(( BASH_VERSINFO >= 4 ))'],
    ['f() { ((BASH_VERSINFO >= 4)) && echo new; }; echo defined', 'defined\n', 'f'],
    ['g() { (( GROUPS == 0 )); }; echo defined', 'defined\n', 'g'],
  ])('a terminal runs %s, and refuses the call', async (line, stdout, call) => {
    const sh = shell();
    expect(await sh.run(line)).toMatchObject({ stdout, stderr: '', exitCode: 0 });
    await expect(sh.run(call)).rejects.toMatchObject({ feature: 'shell.special-parameter' });
  });
  it('`unset` in one line holds in the next, in a sourced file and in a seed', async () => {
    const sh = shell();
    await sh.run('unset GROUPS; GROUPS=5');
    expect(await sh.run('echo $((GROUPS))')).toMatchObject({ stdout: '5\n' });
    expect(await sh.run("eval 'echo $((GROUPS))'; RANDOM=GROUPS")).toMatchObject({
      stdout: '5\n',
      exitCode: 0,
    });
  });
});

it('sh: [[ is a command name, as dash', async () => {
  const sh = new Shell({ fileSystem: new MemoryFsSync(), env: ENV, shName: 'sh' });
  const { stdout, stderr, exitCode } = await sh.run('[[ -d . ]]; echo $?');
  expect({ stdout, exitCode }).toEqual({ stdout: '127\n', exitCode: 0 });
  expect(stderr).toContain('[[: not found');
});
