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
import { MemoryFsSync, linkView } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { type ScriptEnd, runScriptFile } from '../src/script-execution.ts';
import { handedOff } from './_sh-handoff.ts';

/** Prints its arguments, all of stdin and `X`/`NODE_PATH`, exits 7. */
const CHILD =
  "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{console.log(JSON.stringify([process.argv.slice(2),i,process.env.X,process.env.NODE_PATH]));process.exitCode=7})";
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

const FILES: Readonly<Record<string, [string, number]>> = {
  tool: ['#!/bin/sh\necho "tool:$0:$#:$1"', 0o755],
  'bin/tool': ['#!/bin/sh\necho "bin:$0:$@"', 0o755],
  plain: ['p', 0o644],
  'sub/tool2': ['#!/bin/sh\necho "tool2:$0:$@"', 0o755],
  'sub/inner/.keep': ['', 0o644],
  noexec: ['echo ran', 0o644],
  'shadow/sed': ['#!/no/such/interpreter\n', 0o755],
  'k.cjs': [
    "console.log(JSON.stringify(Object.entries(process.env).filter(([k])=>k==='a-b'||k==='__proto__')))",
    0o644,
  ],
  bad: ['#!/no/such/interpreter\n', 0o755],
  't.cjs': [CHILD, 0o644],
  'lp/.keep': ['', 0o644],
};

const LINKS: Readonly<Record<string, string>> = {
  link: 'tool',
  deep: 'sub/inner',
  loop: 'loop',
  shl: '/bin/sh',
  'lp/tool': 'tool',
  'bin/runsh': '/bin/sh',
};

const root = mkdtempSync(join(tmpdir(), 'rifty-sh-exec-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The same files at the same absolute paths on disk (dash) and in a MemoryFsSync (rifty). */
function fixture(name: string, files: Readonly<Record<string, [string, number]>>) {
  const cwd = join(root, name.replace(/\W+/gu, '-'));
  const fs = new MemoryFsSync();
  mkdirSync(join(cwd, 'sub'), { recursive: true });
  fs.mkdirSync(join(cwd, 'sub'), { recursive: true });
  for (const [file, [text, mode]] of Object.entries({ ...FILES, ...files })) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    fs.mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text, { mode });
    fs.writeFileSync(join(cwd, file), new TextEncoder().encode(text), mode);
  }
  // `deep/..` is `sub` (the link's target's parent), not the cwd.
  for (const [link, target] of Object.entries(LINKS)) {
    symlinkSync(target, join(cwd, link));
    linkView(fs).symlinkSync(target, join(cwd, link));
  }
  return { cwd, fs };
}

function capture() {
  const chunks: Buffer[] = [];
  return {
    write: (data: string | Uint8Array) => void chunks.push(Buffer.from(data)),
    text: () => Buffer.concat(chunks).toString(),
  };
}

/** The process's stdin: a file both shells' programs read (or never do). */
function stdin(cwd: string, input: string): number {
  writeFileSync(join(cwd, '.stdin'), input);
  return openSync(join(cwd, '.stdin'), 'r');
}

/** rifty's run of `./test.sh` (handoffs as the Worker takes them); node on the untouched stdin. */
function rifty(
  fs: MemoryFsSync,
  cwd: string,
  args: readonly string[],
  input = '',
  env: Readonly<Record<string, string>> = ENV,
) {
  return handedOff(fs, { cwd, env, args, stdout: capture(), stderr: capture() }, (argv, at) => {
    const fd = stdin(cwd, input);
    const r = spawnSync(process.execPath, argv, { ...at, stdio: [fd, 'pipe', 'pipe'] });
    closeSync(fd);
    if (r.error) throw r.error;
    return [r.status, r.stdout.toString(), r.stderr.toString()];
  });
}

function dash(
  cwd: string,
  args: readonly string[],
  input = '',
  env: Readonly<Record<string, string>> = ENV,
) {
  const fd = stdin(cwd, input);
  const r = spawnSync('/bin/dash', ['./test.sh', ...args], {
    cwd,
    env,
    stdio: [fd, 'pipe', 'pipe'],
    encoding: 'utf8',
  });
  closeSync(fd);
  return [r.status, asRifty(r.stdout), asRifty(r.stderr)] as const;
}

/** Each row runs `dash ./test.sh <args>` live and the same file through rifty's executor. */
const rows: [name: string, source: string, args?: string[]][] = [
  ['positional', 'echo "$0" "$#" "<$1>"; exec node t.cjs "$@"', ['a b', '', '*']],
  ['zero args', 'exec node t.cjs start "$@" end'],
  ['fields', 'exec node t.cjs pre"$@"post', ['a b', 'c', '']],
  ['unquoted fields', 'x="a  b"; exec node t.cjs $x $1 "" $EMPTY', [' c d ']],
  ['substitution', `x=$(echo a; echo b; echo; echo); echo "<$x>"; y=$(false); echo "$?"`],
  ['compound', 'if false; then echo no; elif [ -z "$EMPTY" ]; then echo yes; else echo no; fi'],
  ['patterns', 'case "$1" in "a*"|b) echo quoted;; */z|d) echo match;; *) echo no;; esac', ['a/z']],
  ['subshell state', 'a=1; (a=2; echo "$a:$PWD"); a=3 | true; echo "$a:$PWD"'],
  ['export', 'a=before; export a; a=after; export b="$a ok" c=*; echo "$a:$b:$c"'],
  ['status', 'false && echo skipped || echo "$?"; true | false; echo "$?"; exit 13; echo bad'],
  ['test', '[ -x tool ] && test -f tool && test -d sub && [ -n "$1" ] && echo yes', ['1']],
  ['test false', '[ -x plain ] || echo no; test -z "$1" && echo empty; [ -x absent ]; echo $?'],
  [
    'test bang',
    '[ "!" = "!" ]; echo "$?"; [ ! = x ]; echo "$?"; [ ! -n "" ]; echo "$?"; [ ! -e -n ]; echo "$?"',
  ],
  [
    'test bang operand',
    'test ! !; echo "$?"; [ ! ! = a ]; echo "$?"; test ! "$1"; echo "$?"; [ ! "$1" != = ]; echo "$?"',
    ['!'],
  ],
  ['test numbers', '[ 3 -gt 12 ]; echo "$?"; [ -3 -lt 0 ]; echo "$?"; [ 007 -eq 7 ]; echo "$?"'],
  ['test trailing slash', '[ -e tool/ ]; echo $?; [ -f tool/ ]; echo $?; [ -d sub/ ]; echo $?'],
  [
    'test forms decided when run',
    'o=!; test "$o" a = b; echo $?; b="]"; [ -n x "$b"; echo $?; s=-e; echo a | sed "$s" s/a/b/',
  ],
  ['lookup', 'command -v echo; command -v absent >/dev/null 2>&1 || echo missing; command -v sed'],
  [
    'command -v as dash',
    'command -v if; command -v bg; command -v chdir; command -v source; echo $?; command -v ps; command -v kill',
  ],
  [
    'PATH entries as written',
    'PATH=sub:$PATH; command -v tool2; PATH=.:/usr//bin; command -v tool; command -v cat; exec tool2 a',
  ],
  [
    'case matches bytes',
    'case é in ?) echo one;; ??) echo two;; esac; case "$1" in *CYGWIN*|*MINGW*|*MSYS*) echo w;; *) echo l;; esac',
    ['é'],
  ],
  ['command -v node', 'command -v node; echo "$?"'],
  ['command -v status', 'command -v absent; echo "$?"; PATH=/absent command -v node; echo "$?"'],
  ['program on PATH', 'PATH=/absent uname; echo "$?"; uname; PATH=/absent; dirname a/b; echo "$?"'],
  ['redirects', '(echo hi >&2) 2>&1 > /dev/null; (echo bye >&2) >/dev/null 2>&1; echo err >&2'],
  ['compound redirects', 'case $(echo in >&2; echo x) in x) echo matched;; esac 2>/dev/null'],
  ['sed slash', String.raw`echo "$1" | sed -e 's,\\,/,g'; echo a/b | sed 's/\//:/'`, ['a/b']],
  [
    'sed lines',
    'echo oneone | sed s/one/two/ | sed -e s,one,three,g; echo x </dev/null | sed s/x/y/',
  ],
  ['nested', String.raw`d=$(dirname "$(echo "$0" | sed -e 's,\\,/,g')"); echo "$d"`],
  ['backticks', 'd=`dirname "$0"`; echo "$d" `echo "a  b"`'],
  ['dirname', "dirname //a; dirname a//b; dirname /; dirname ''; dirname a/; dirname ."],
  ['uname', 'case `uname` in *Linux*) echo yes;; *) echo no;; esac; uname -s'],
  ['echo options', "echo -n x; echo -n; echo -e y; echo -- z; echo ''; echo 'é 日'"],
  ['exit status', 'false; exit'],
  ['empty file', ''],
  [
    'branch status',
    'if (exit 5); then :; else echo "else $?"; fi; (exit 7); case x in x) echo "arm $?";; esac; false; case x in x) ;; esac; echo "empty $?"',
  ],
  [
    'assignments',
    'a=1 b="$a"2; echo "$b"; foo="a b"; export bar=$foo; echo "$bar"; x="$@"; echo "<$x>"; case "$@" in "p q") echo joined;; esac',
    ['p', 'q'],
  ],
  ['quoted glob', 'x=foo; echo "*"$x "?"$x'],
  // The script's own `exec`: rifty's handoff, run by the real program, against dash's.
  ['exec assignments', 'X=ok exec node t.cjs a'],
  ['exec a missing program', 'echo a; exec ./absent b; echo no'],
  ['exec a directory', 'exec ./sub'],
  ['exec a missing interpreter', 'exec ./bad'],
  ['exec a builtin name', 'e=echo; PATH=/absent; exec $e hi'],
  ['exec a special builtin name', 'e=exit; exec "$e"'],
  ['exec a file with a trailing slash', 'echo a; exec ./tool/'],
  ['exec through a link', 'exec ./link q'],
  ['exec a spelled path', 'exec .//sub/../tool r'],
  ['exec with a prefix PATH', 'PATH=/absent exec node t.cjs'],
  ['exec a sh file on PATH', 'PATH="$PWD/bin:$PATH"; exec tool a "b c"'],
  ['exec sh', 'exec /bin/sh ./tool q'],
  ['exec sh on a missing file', 'exec /bin/sh ./absent.sh'],
  // Each component as open/execve meets it: `..` after a link is its target's parent.
  ['exec through a linked dir', 'exec ./deep/../tool2 a'],
  ['sh through a linked dir', 'exec /bin/sh ./deep/../tool2 b'],
  ['exec past a missing dir', 'exec ./missing/../tool'],
  ['exec past a file', 'exec ./tool/.'],
  ['exec a program with a trailing slash', 'exec /bin/sh/ ./tool'],
  ['exec a directory on PATH', 'PATH=.; exec sub'],
  ['exec a link loop', 'exec ./loop'],
  ['sh on a link loop', 'exec /bin/sh ./loop'],
  [
    'lookup by components',
    'PATH=missing/..; command -v tool; echo $?; PATH=deep/..; command -v tool2; PATH=.:/bin; command -v loop; echo $?',
  ],
  [
    'test machine programs',
    '[ -x /bin/sh ]; echo $?; [ -f /bin/sh ]; echo $?; [ -d /usr/bin ]; echo $?',
  ],
  ['byte order mark', 'echo "$(echo \ufeffhi)"; echo \ufeffa | sed s/a/b/'],
  ['many fields', `v='${'x '.repeat(150_000)}'; : $v; echo ok`],
  // The resolved file runs; what the program sees is spelled as the caller wrote it.
  ['exec keeps the words', 'exec sh ./tool /bin/sh'],
  ['exec a link keeps the words', 'exec ./link "$PWD/tool"'],
  ['exec a link to sh keeps the words', 'exec ./shl ./tool /bin/sh'],
  ['sh names itself as exec spelled it', 'exec sh absent'],
  ['sh by path names itself as spelled', 'exec /usr/bin/sh absent'],
  ['sh by a link names itself as spelled', 'exec ./shl absent'],
  ['a link loop on PATH is passed over', 'PATH=lp:.:/bin; command -v tool; echo $?; exec tool x'],
  ['a link loop alone on PATH', 'PATH=lp:/bin; command -v tool; echo $?; exec tool'],
  [
    'tilde only where an assignment begins',
    'e="export v=1"; $e x=a=~/hi; echo "$x"; export y=a=~/hi; echo "$y"; z=b=~/c; echo "$z"',
  ],
  [
    'export named by an expansion',
    'e="export v=1"; s="a b"; $e x=$s; echo "$x"; x="1 b=2"; e=""; $e export a=$x; echo "$a:$b"',
  ],
  // `exit`'s operand as dash's number() reads it (exit-status.ts), the `sh -c` line's meaning.
  ['exit an illegal number', 'echo a; exit x; echo b'],
  ['exit past 255', 'exit 256'],
  ['exit past INT_MAX', 'echo a\nexit 2147483648'],
  ['exit an expanded operand', 'x=300; exit $x'],
  ['exit with a sign and blanks', 'exit " +7 "'],
  ['exit illegal in a pipeline stage', 'echo a | exit -1; echo "after $?"'],
];

describe.runIf(process.platform === 'linux')('script files against dash', () => {
  it.each(rows)('%s', async (name, source, args = []) => {
    const { cwd, fs } = fixture(name, { 'test.sh': [`#!/bin/sh\n${source}\n`, 0o644] });
    expect(await rifty(fs, cwd, args, 'in\n')).toEqual(dash(cwd, args, 'in\n'));
  });

  // The target runs where the script's search found it: a PATH set, not exported, from an
  // environment without one; a file at rifty's `/bin/sh` the search never met changes nothing.
  it.each([
    ['PATH=bin; exec runsh ./tool x', false],
    ['PATH=/usr/bin; exec sh ./tool x', false],
    ['PATH=/usr/bin; exec sh ./tool x', true],
    ['PATH=bin:/usr/bin; exec runsh absent', false],
  ])('exec %s from an empty environment (a file at /bin/sh: %s)', async (source, shadow) => {
    const { cwd, fs } = fixture(`unexported ${source} ${shadow}`, {
      'test.sh': [`#!/bin/sh\n${source}\n`, 0o644],
    });
    if (shadow) {
      fs.mkdirSync('/bin', { recursive: true });
      fs.writeFileSync('/bin/sh', new TextEncoder().encode('echo vfs-sh\n'), 0o755);
    }
    expect(await rifty(fs, cwd, [], '', {})).toEqual(dash(cwd, [], '', {}));
  });

  /** cmd-shim 7 text pnpm 11.5.2 writes, for a bin `#!/usr/bin/env node` (n), `#!/bin/sh` (a), without `#!` (d). */
  const shim = (target: string) => {
    const exec = {
      n: [
        'if [ -x "$basedir/node" ]; then',
        '  exec "$basedir/node"  "$basedir/../pkg/n.cjs" "$@"',
        'else',
        '  exec node  "$basedir/../pkg/n.cjs" "$@"',
        'fi',
      ],
      a: [
        'if [ -x "$basedir//bin/sh" ]; then',
        '  exec "$basedir//bin/sh"  "$basedir/../pkg/a" "$@"',
        'else',
        '  exec /bin/sh  "$basedir/../pkg/a" "$@"',
        'fi',
      ],
      d: ['exec "$basedir/../pkg/d"   "$@"', 'exit $?'],
    }[target]!;
    return [
      '#!/bin/sh',
      `basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")`,
      '',
      'case `uname` in',
      '    *CYGWIN*|*MINGW*|*MSYS*)',
      '        if command -v cygpath > /dev/null 2>&1; then',
      '            basedir=`cygpath -w "$basedir"`',
      '        fi',
      '    ;;',
      'esac',
      '',
      'if [ -z "$NODE_PATH" ]; then',
      '  export NODE_PATH="/p/node_modules/.pnpm/node_modules"',
      'else',
      '  export NODE_PATH="/p/node_modules/.pnpm/node_modules:$NODE_PATH"',
      'fi',
      ...exec,
      `# cmd-shim-target=/p/node_modules/pkg/${target}`,
      '',
    ].join('\n');
  };
  it.each(['n', 'a', 'd'])(
    "pnpm's launcher for bin form %s hands off as dash's exec",
    async (form) => {
      const { cwd, fs } = fixture(`launcher ${form}`, {
        'test.sh': [shim(form), 0o755],
        'pkg/n.cjs': [CHILD, 0o644],
        'pkg/a': ['#!/bin/sh\necho "a:$0:$*:$NODE_PATH"; exec node ./t.cjs "$@"', 0o755],
        'pkg/d': ['echo "d:$0:$*:$NODE_PATH"', 0o755],
      });
      const args = ['a b', '', '*'];
      expect(await rifty(fs, cwd, args, 'piped\n')).toEqual(dash(cwd, args, 'piped\n'));
    },
  );

  it('hands off with exported variables only, the program found as execvp did', async () => {
    const { cwd, fs } = fixture('handoff', {
      'test.sh': ['#!/bin/sh\nexport NODE_PATH=/n\nlocal=private\nexec node t.cjs a\n', 0o644],
    });
    const end = await runScriptFile('./test.sh', [], {
      cwd,
      env: ENV,
      fileSystem: fs,
      stdout: capture(),
      stderr: capture(),
    });
    expect(end).toEqual({
      kind: 'exec',
      file: 'node',
      // NODE_DIR is the host's; in this file system `node` is this machine's, in /usr/bin.
      target: '/usr/bin/node',
      argv: ['t.cjs', 'a'],
      cwd,
      env: { ...ENV, NODE_PATH: '/n', PWD: cwd },
    } satisfies ScriptEnd);
  });
});

/** An environment with odd names (an object literal would take `__proto__` as its prototype). */
const ODD_ENV: Readonly<Record<string, string>> = JSON.parse(
  JSON.stringify({ ...ENV, 'a-b': '1' }).replace(/^\{/u, '{"__proto__":"yes",'),
);

/**
 * Known differences from dash outside launcher forms, declared (compat ⚠️, backlog
 * shell/sh-executor-dash-differences.md): dash's reading next to rifty's, both pinned. A change
 * to either reds the row; a fix deletes it with its backlog line.
 */
describe.runIf(process.platform === 'linux')('declared differences from dash', () => {
  type Reading = readonly [number | null, string, string];
  it.each<[string, string, Reading, Reading | string, Readonly<Record<string, string>>?]>([
    [
      'a file without its interpreter shadows a program on PATH',
      'PATH=shadow:$PATH; echo a | sed s/a/b/',
      [0, 'b\n', ''],
      'shell.script.external-command',
    ],
    [
      "dash's own variables",
      'echo "[$PS1][$PS2][$PS4][$OPTIND]"; [ -n "$PPID" ]; echo $?; echo "[$IFS]"',
      [0, '[$ ][> ][+ ][1]\n0\n[ \t\n]\n', ''],
      [0, '[][][][]\n1\n[]\n', ''],
    ],
    [
      "dash's PATH when the environment has none",
      'echo "$PATH"; command -v sed',
      [0, '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin\n/usr/bin/sed\n', ''],
      [0, '\n/bin/sed\n', ''],
      {},
    ],
    [
      'environment names',
      'exec node k.cjs',
      [0, '[["__proto__","yes"]]\n', ''],
      [0, '[["__proto__","yes"],["a-b","1"]]\n', ''],
      ODD_ENV,
    ],
    [
      'a file without the execute bit',
      'exec ./noexec',
      [126, '', './test.sh: 2: exec: ./noexec: Permission denied\n'],
      [0, 'ran\n', ''],
    ],
    ['an empty substitution', 'false; x=$(); echo $?', [0, '0\n', ''], [0, '1\n', '']],
    [
      'a line number inside backticks',
      'echo 1\necho 2\nx=`echo a; echo b; PATH=/absent uname`',
      [127, '1\n2\n', './test.sh: 1: uname: not found\n'],
      [127, '1\n2\n', './test.sh: 4: uname: not found\n'],
    ],
    [
      'a line number after a line continuation',
      'x=7 \\\nexit bad',
      [2, '', './test.sh: 2: exit: Illegal number: bad\n'],
      [2, '', './test.sh: 3: exit: Illegal number: bad\n'],
    ],
    // The machine's files are not in rifty's file system: its programs and `/bin`, `/usr/bin` only.
    ['a device', '[ -e /dev/null ]; echo $?', [0, '0\n', ''], [0, '1\n', '']],
    ['a machine directory', '[ -d /usr/sbin ]; echo $?', [0, '0\n', ''], [0, '1\n', '']],
    [
      "sh reading a machine program's file",
      'exec sh /bin/sh',
      [2, '', expect.stringMatching(/^\/bin\/sh: \d+: Syntax error: /u)],
      [2, '', 'sh: 0: cannot open /bin/sh: No such file\n'],
    ],
  ])('%s', async (name, source, theirs, ours, env = ENV) => {
    const { cwd, fs } = fixture(`declared ${name}`, {
      'test.sh': [`#!/bin/sh\n${source}\n`, 0o644],
    });
    expect(dash(cwd, [], '', env)).toEqual(theirs);
    if (typeof ours === 'string') await expect(rifty(fs, cwd, [], '', env)).rejects.toThrow(ours);
    else expect(await rifty(fs, cwd, [], '', env)).toEqual(ours);
  });
});

// The file's place after an interpreter (an env chain, `env -S`): the pathname as written, as the
// kernel hands it on (Decision 167).
describe.runIf(process.platform === 'linux')("the file's place after an interpreter", () => {
  it.each([
    ['an env chain by path', 'exec ./script arg', './script|arg'],
    ['an env chain on PATH', 'PATH=.:$PATH; exec script arg', './script|arg'],
    ['an env chain through a link', 'exec ./linked arg', './linked|arg'],
    ['env -S node with a script', 'exec ./main arg', '["./main","arg"]'],
  ])('%s', async (name, source, theirs) => {
    const { cwd, fs } = fixture(`declared ${name}`, {
      'test.sh': [`#!/bin/sh\n${source}\n`, 0o644],
      'runner.cjs': ['console.log(JSON.stringify(process.argv.slice(2)))', 0o644],
      main: ['#!/usr/bin/env -S node runner.cjs\n', 0o755],
    });
    for (const [file, text] of [
      ['interp', '#!/bin/sh\necho "$1|$2"\n'],
      ['script', `#!/usr/bin/env ${cwd}/interp\n`],
    ] as const) {
      writeFileSync(join(cwd, file), text, { mode: 0o755 });
      fs.writeFileSync(join(cwd, file), new TextEncoder().encode(text), 0o755);
    }
    symlinkSync('script', join(cwd, 'linked'));
    linkView(fs).symlinkSync('script', join(cwd, 'linked'));
    const reading = dash(cwd, [], '', ENV);
    expect(reading).toEqual([0, `${theirs}\n`, '']);
    expect(await rifty(fs, cwd, [], '', ENV)).toEqual(reading);
  });
});

/** `echo early`, then `tail`, through rifty. */
async function refusal(tail: string) {
  const fs = new MemoryFsSync();
  fs.writeFileSync('/test.sh', new TextEncoder().encode(`echo early\n${tail}\n`), 0o644);
  fs.writeFileSync('/tool', new TextEncoder().encode('#!/bin/sh\n'), 0o755);
  fs.mkdirSync('/s', { recursive: true });
  fs.writeFileSync('/s/sed', new TextEncoder().encode('#!/bin/sh\n'), 0o755);
  const stdout = capture();
  const stderr = capture();
  const run = runScriptFile('/test.sh', [], {
    cwd: '/',
    env: ENV,
    fileSystem: fs,
    stdout,
    stderr,
  });
  return { run, stdout, stderr, fs };
}

describe('preflight refuses before any effect', () => {
  it.each([
    ['sed -n p', 'shell.script.sed'],
    ["echo a | sed 's/a*/b/'", 'shell.script.sed'],
    ["echo a | sed 's/a/&&/'", 'shell.script.sed'],
    ['echo a | sed s/a/b/ file', 'shell.script.sed'],
    ['sed s/a/b/', 'shell.script.sed'],
    ["false && echo a | sed '1d'", 'shell.script.sed'],
    ['if false; then test -t 1; fi', 'shell.script.test'],
    ['[ a \\< b ]', 'shell.script.test'],
    ['[ \\( a \\) ]', 'shell.script.test'],
    ['[ a = b', 'shell.script.test'],
    ['[ ! ! x ]', 'shell.script.test'],
    ['case x in y) command -V unknown;; esac', 'shell.script.command'],
    ['command echo hi', 'shell.script.command'],
    ['printf x', 'shell.script.builtin'],
    ['cd sub', 'shell.script.builtin'],
    ['export', 'shell.script.export'],
    ['dirname -z a', 'shell.script.dirname'],
    ['uname -a', 'shell.script.uname'],
    ['exec >/dev/null', 'shell.script.exec'],
    ['echo one >out', 'shell.script.redirect'],
    ['if false; then echo <in; fi', 'shell.script.redirect'],
    ['f=out; echo x >"$f"', 'shell.script.redirect'],
    ['echo hi 0>/dev/null', 'shell.script.fd'],
    ['echo hi 1</dev/null', 'shell.script.fd'],
    ['echo "$(echo $((1)))"', 'shell.script.arithmetic'],
    ['exec node t.cjs >/dev/null', 'shell.script.exec'],
    ['if true; then exec node t.cjs; fi 2>&1', 'shell.script.exec'],
    ['(exec node t.cjs)', 'shell.script.exec'],
    ['v=$(exec node t.cjs)', 'shell.script.exec'],
    ['exec node t.cjs | true', 'shell.script.exec'],
    ['exec sh -c "echo x"', 'shell.script.exec'],
    ['exec /bin//sh -c "echo x"', 'shell.script.exec'],
    ['exec /usr/bin/../bin/./sh -c "echo x"', 'shell.script.exec'],
    ['exec sh -e s', 'child_process.sh.invocation'],
    ['exec node -C prod t.cjs', 'child_process.sh.exec-node-option'],
    ['exec /usr/local/bin/node --no-warnings t.cjs', 'child_process.sh.exec-node-option'],
    ['IFS=:', 'shell.script.ifs'],
    ['case x in [xy]) echo y;; esac', 'shell.script.case-pattern'],
    ['case "a b" in "$@") echo y;; esac', 'shell.script.case-pattern'],
    ['case x in é) echo y;; esac', 'shell.script.case-pattern'],
    ['echo "${00}"', 'shell.script.parameter'],
    ['a=$(echo A >&2) 2>/dev/null', 'shell.script.redirect'],
    ['x=a; echo [$x]1', 'shell.script.pathname'],
    ["echo 'a\\tb'", 'shell.script.echo'],
    ['[ " 4" -eq 4 ]', 'shell.script.test'],
    ['[ x -lt 1 ]', 'shell.script.test'],
    ['test 0 -eq 0000000000000000', 'shell.script.test'],
    ['command -v /bin/sh', 'shell.script.command'],
    ['command -v -x', 'shell.script.command'],
    ['command -v -v -v', 'shell.script.command'],
    ["echo a | sed 's§a§b§'", 'shell.script.sed'],
    ['x=~/a', 'shell.script.tilde'],
    ['export y=a:~/b', 'shell.script.tilde'],
    ['echo a[1]', 'shell.script.pathname'],
    ['export "IFS=:"', 'shell.script.ifs'],
    ['echo "${4294967297}"', 'shell.script.parameter'],
  ])('%s', async (tail, feature) => {
    const { run, stdout, stderr } = await refusal(tail);
    await expect(run).rejects.toThrow(feature);
    expect([stdout.text(), stderr.text()]).toEqual(['', '']);
  });
});

describe('a form known only when run refuses at its command, before its effect', () => {
  it.each([
    ['c=cat; $c x', 'shell.script.external-command'],
    // A literal program name too: a launcher names one in a branch Linux never takes.
    ['cat x', 'shell.script.external-command'],
    ['./tool', 'shell.script.external-command'],
    ['node t.cjs', 'shell.script.external-command'],
    ['v=$(/bin/echo x)', 'shell.script.external-command'],
    ['c=./tool; $c', 'shell.script.external-command'],
    ['PATH=/s:$PATH; echo a | sed s/a/b/', 'shell.script.external-command'],
    ['opt=-V; command $opt echo', 'shell.script.command'],
    ['b=unset; x=1; $b x', 'shell.script.builtin'],
    ['t=\'<\'; [ a "$t" b ]', 'shell.script.test'],
    // A directory's size is its filesystem's (ext4 4096, an empty btrfs one 0).
    ['[ -s /s ] && echo sized', 'shell.script.test'],
    ["x=sed; echo a | $x 's/a*/b/'", 'shell.script.sed'],
    ['e=echo; exec $e hi', 'shell.script.exec'],
    ['e=; exec $e >/dev/null', 'shell.script.exec'],
    ['exec echo hi', 'shell.script.exec'],
    ['exec ps', 'shell.script.exec'],
    ['exec /usr/bin/sed s/a/b/', 'shell.script.exec'],
    ['s=/bin//sh; exec "$s" -c x', 'shell.script.exec'],
    ["x='\\0101'; echo $x", 'shell.script.echo'],
    ['o=--no-warnings; exec node $o t.cjs', 'child_process.sh.exec-node-option'],
    ["v='a*'; echo $v", 'shell.script.pathname'],
    ['v="IFS=:"; export "$v"', 'shell.script.ifs'],
    ['e=export; $e a=~/x', 'shell.script.tilde'],
    ['e=export; $e a=x:~/y', 'shell.script.tilde'],
    ['e="export v=1"; $e x=~/hi', 'shell.script.tilde'],
    ['e=; $e export a=~/x', 'shell.script.tilde'],
    ['e=export; $unset $e x=~/hi', 'shell.script.tilde'],
  ])('%s', async (tail, feature) => {
    const { run, stdout, stderr, fs } = await refusal(tail);
    await expect(run).rejects.toThrow(feature);
    expect([stdout.text(), stderr.text(), fs.existsSync('/out')]).toEqual(['early\n', '', false]);
  });
});

// A file gone between the lookup and the open: never another file (dash: cannot open, 2).
it('opens the file it was given, absolute or not', async () => {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/c/abs', { recursive: true });
  fs.writeFileSync('/c/abs/gone', new TextEncoder().encode('echo alternate\n'), 0o755);
  const stdout = capture();
  const run = runScriptFile('/abs/gone', [], {
    cwd: '/c',
    env: ENV,
    fileSystem: fs,
    stdout,
    stderr: capture(),
  });
  await expect(run).rejects.toMatchObject({ code: 'ENOENT', path: '/abs/gone' });
  expect(stdout.text()).toBe('');
});

// The kernel walks a link's target part by part, however long (the VFS takes any length).
it('reaches through a link of any length', async () => {
  const fs = new MemoryFsSync();
  fs.writeFileSync('/test.sh', new TextEncoder().encode('[ -f ./big ]; echo $?\n'), 0o644);
  linkView(fs).symlinkSync(`${'/'.repeat(150_000)}bin/sh`, '/big');
  const stdout = capture();
  const end = await runScriptFile('/test.sh', [], {
    cwd: '/',
    env: ENV,
    fileSystem: fs,
    stdout,
    stderr: capture(),
  });
  expect([end, stdout.text()]).toEqual([{ kind: 'exit', code: 0 }, '0\n']);
});
