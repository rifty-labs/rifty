import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it } from 'vitest';
import { type ScriptEnd, type ScriptStdio, runScriptFile } from '../src/script-execution.ts';

/** Each row runs `dash ./test.sh <args>` live and the same file through rifty's executor. */
const rows: [name: string, source: string, args?: string[]][] = [
  ['positional', 'printf "<%s>" "$0" "$#" "$1" "$@"', ['a b', '', '*']],
  ['zero args', 'printf "<%s>" start "$@" end'],
  ['fields', 'printf "<%s>" pre"$@"post', ['a b', 'c', '']],
  ['unquoted fields', 'x="a  b"; printf "<%s>" $x $1 "" $EMPTY', [' c d ']],
  ['substitution', `x=$(printf 'a\\nb\\n\\n'); printf '<%s>' "$x"; y=$(false); echo "$?"`],
  ['compound', 'if false; then echo no; elif [ -z "$EMPTY" ]; then echo yes; else echo no; fi'],
  ['patterns', 'case "$1" in "a*"|b) echo quoted;; */z|d) echo match;; *) echo no;; esac', ['a/z']],
  ['subshell state', 'a=1; (a=2; echo "$a:$PWD"); a=3 | cat; echo "$a:$PWD"'],
  ['export', 'a=before; export a; a=after; export b="$a ok"; echo "$a:$b"'],
  ['status', 'false && echo skipped || echo "$?"; true | false; echo "$?"; exit 13; echo bad'],
  ['test', '[ -x tool ] && test -f tool && test -d sub && [ -n "$1" ] && echo yes', ['1']],
  ['test false', '[ -x plain ] || echo no; test -z "$1" && echo empty; [ -x absent ]; echo $?'],
  ['lookup', 'command -v echo; command -v absent >/dev/null 2>&1 || echo missing'],
  ['redirects', '(echo hi >&2) 2>&1 > /dev/null; (echo bye >&2) >/dev/null 2>&1; echo err >&2'],
  ['null input', 'node t.cjs a </dev/null; echo "after $?"'],
  ['sed slash', String.raw`printf '%s\n' 'a\b\c' | sed -e 's,\\,/,g'`],
  ['sed lines', String.raw`printf 'oneone\none' | sed 's|one|<&&>|' | sed -e 's/one/two/g'`],
  ['nested', String.raw`d=$(dirname "$(echo "$0" | sed -e 's,\\,/,g')"); echo "$d"`],
  ['backticks', 'd=`dirname "$0"`; echo "$d" `echo "a  b"`'],
  ['uname', 'case `uname` in *Linux*) echo yes;; *) echo no;; esac; uname'],
  ['echo escapes', String.raw`echo 'a\tb\\c' -n; echo -n x; echo '\0101'; echo 'd\ce'; echo end`],
  ['exit status', 'false; exit'],
  ['empty file', ''],
  ['child', 'echo in | node t.cjs a "b c"; echo "after $?"'],
  // dash runs these `exec`s in another process: the child's status ends that subshell only.
  ['exec in pipeline', 'exec node t.cjs a | cat; echo "after $?"; echo x | exec node t.cjs b'],
  ['exec in subshell', '(exec node t.cjs a; echo no); echo "after $?"'],
  ['exec in substitution', 'v=$(exec node t.cjs a; echo no); echo "after $? [$v]"'],
  [
    'branch status',
    'if (exit 5); then :; else echo "else $?"; fi; (exit 7); case x in x) echo "arm $?";; esac; false; case x in x) ;; esac; echo "empty $?"',
  ],
  [
    'command -v status',
    'command -v absent; echo "$?"; command -v echo absent; echo "$?"; command -v absent echo; echo "$?"',
  ],
  [
    'assignments',
    'a=1 b="$a"2; echo "$b"; foo="a b"; export bar=$foo; echo "$bar"; x="$@"; echo "<$x>"; case "$@" in "p q") echo joined;; esac',
    ['p', 'q'],
  ],
  ['quoted glob', 'x=foo; echo "*"$x "?"$x'],
  ['test bang', '[ "!" = "!" ]; echo "$?"; [ ! = x ]; echo "$?"; [ ! -n "" ]; echo "$?"'],
  [
    'program paths',
    '/bin/echo hi; echo a | /bin/sed s/a/b/; command -v /bin/sh; PATH=/absent uname; echo "$?"',
  ],
  ['sed literal star', String.raw`printf 'a*b\n' | sed 's/^*/X/'; printf '*b\n' | sed 's/^*/X/'`],
];

/** Prints its arguments and stdin, exits 7. */
const CHILD =
  "let i='';process.stdin.on('data',d=>i+=d).on('end',()=>{console.log(JSON.stringify([process.argv.slice(2),i]));process.exitCode=7})";
const NODE_DIR = process.execPath.slice(0, process.execPath.lastIndexOf('/'));

const root = mkdtempSync(join(tmpdir(), 'rifty-sh-exec-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** The same files at the same absolute paths on disk (dash) and in a MemoryFsSync (rifty): neither sees the other's writes. */
function fixture(name: string, files: Readonly<Record<string, [string, number]>>) {
  const cwd = join(root, name.replaceAll(' ', '-'));
  const fs = new MemoryFsSync();
  mkdirSync(join(cwd, 'sub'), { recursive: true });
  fs.mkdirSync(join(cwd, 'sub'), { recursive: true });
  for (const [file, [text, mode]] of Object.entries(files)) {
    writeFileSync(join(cwd, file), text, { mode });
    fs.writeFileSync(join(cwd, file), new TextEncoder().encode(text), mode);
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

/** The script's children are real processes; this machine's `node` (a program dir's) is this Node. */
function nativeSpawn(file: string, argv: readonly string[], stdio: ScriptStdio) {
  const program = file === '/usr/local/bin/node' ? process.execPath : file;
  const child = spawn(program, argv, { cwd: stdio.cwd, env: { ...stdio.env } });
  child.stdout.on('data', (chunk: Buffer) => stdio.stdout.write(chunk));
  child.stderr.on('data', (chunk: Buffer) => stdio.stderr.write(chunk));
  void (async () => {
    for (let chunk = await stdio.stdin?.read(); chunk; chunk = await stdio.stdin?.read())
      child.stdin.write(chunk);
    child.stdin.end();
  })();
  return new Promise<{ code: number; signal: null } | { code: null; signal: string }>((resolve) =>
    child.once('close', (code, signal) =>
      resolve(signal === null ? { code: code ?? 0, signal: null } : { code: null, signal }),
    ),
  );
}

function rifty(fs: MemoryFsSync, cwd: string, args: readonly string[]) {
  const stdout = capture();
  const stderr = capture();
  const run = runScriptFile('./test.sh', args, {
    cwd,
    env: { PATH: '/usr/local/bin:/usr/bin:/bin' },
    fileSystem: fs,
    stdout,
    stderr,
    programs: ['node'],
    spawn: nativeSpawn,
  });
  return { run, stdout, stderr };
}

describe.runIf(process.platform === 'linux')('script files against dash', () => {
  for (const [name, source, args = []] of rows) {
    it(name, async () => {
      const { cwd, fs } = fixture(name, {
        'test.sh': [`#!/bin/sh\n${source}\n`, 0o644],
        tool: ['#!/bin/sh\nexit 0', 0o755],
        plain: ['p', 0o644],
        't.cjs': [CHILD, 0o644],
      });
      const dash = spawnSync('/bin/dash', ['./test.sh', ...args], {
        cwd,
        env: { PATH: `${NODE_DIR}:/usr/bin:/bin` },
        encoding: 'utf8',
      });
      const { run, stdout, stderr } = rifty(fs, cwd, args);
      expect(await run).toEqual({ kind: 'exit', code: dash.status });
      expect(stdout.text()).toBe(dash.stdout);
      expect(stderr.text()).toBe(dash.stderr);
    });
  }

  it("hands an unchanged pnpm launcher's exec to the caller with exported variables only", async () => {
    // cmd-shim 7 text pnpm 11.5.2 writes, absolute NODE_PATH and all.
    const shim = (cwd: string) =>
      [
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
        `  export NODE_PATH="${cwd}/node_modules/.pnpm/node_modules"`,
        'else',
        `  export NODE_PATH="${cwd}/node_modules/.pnpm/node_modules:$NODE_PATH"`,
        'fi',
        'localvar=private',
        'if [ -x "$basedir/node" ]; then',
        '  exec "$basedir/node"  "$basedir/../target.cjs" "$@"',
        'else',
        '  exec node  "$basedir/../target.cjs" "$@"',
        'fi',
        '',
      ].join('\n');
    const target =
      'console.log(JSON.stringify([process.argv.slice(2),process.env.NODE_PATH,process.env.localvar]));process.exitCode=9;';
    const cwd = join(root, 'launcher');
    mkdirSync(join(cwd, 'bin'), { recursive: true });
    writeFileSync(join(cwd, 'bin/test.sh'), shim(cwd), { mode: 0o755 });
    writeFileSync(join(cwd, 'target.cjs'), target);
    const args = ['a b', '', '*'];
    const nodeDir = process.execPath.slice(0, process.execPath.lastIndexOf('/'));
    const env = { PATH: `${nodeDir}:/usr/bin:/bin`, NODE_PATH: '/pre' };
    const dash = spawnSync('/bin/dash', ['./bin/test.sh', ...args], { cwd, env, encoding: 'utf8' });
    expect(dash.status).toBe(9);

    const fs = new MemoryFsSync();
    fs.mkdirSync(join(cwd, 'bin'), { recursive: true });
    fs.writeFileSync(join(cwd, 'bin/test.sh'), new TextEncoder().encode(shim(cwd)), 0o755);
    fs.writeFileSync(join(cwd, 'target.cjs'), new TextEncoder().encode(target), 0o644);
    const stdout = capture();
    const end = await runScriptFile('./bin/test.sh', args, {
      cwd,
      env,
      fileSystem: fs,
      stdout,
      stderr: capture(),
      programs: ['node'],
      spawn: () => Promise.reject(new Error('no child expected')),
    });
    expect(stdout.text()).toBe('');
    expect(end).toEqual({
      kind: 'exec',
      file: 'node',
      argv: ['./bin/../target.cjs', ...args],
      cwd,
      env: { ...env, NODE_PATH: `${cwd}/node_modules/.pnpm/node_modules:/pre`, PWD: cwd },
    } satisfies ScriptEnd);
    // The handoff, run by the real program, prints what dash's exec printed.
    if (end.kind !== 'exec') throw new Error('expected exec');
    const replaced = spawnSync(end.file, end.argv, {
      cwd: end.cwd,
      env: end.env,
      encoding: 'utf8',
    });
    expect([replaced.status, replaced.stdout, replaced.stderr]).toEqual([
      dash.status,
      dash.stdout,
      dash.stderr,
    ]);
  });

  // The script's own `exec`: rifty's handoff, run by the real program, against dash's exec.
  it.each([
    ['assignments reach the program', 'X=ok exec node e.cjs a'],
    ['a missing program', 'echo a; exec ./absent b; echo no'],
    ['a directory', 'exec ./sub'],
  ])('exec: %s', async (name, source) => {
    const { cwd, fs } = fixture(`exec ${name}`, {
      'test.sh': [`#!/bin/sh\n${source}\n`, 0o644],
      'e.cjs': ['console.log(JSON.stringify([process.argv.slice(2),process.env.X]))', 0o644],
    });
    const env = { PATH: `${NODE_DIR}:/usr/bin:/bin` };
    const dash = spawnSync('/bin/dash', ['./test.sh'], { cwd, env, encoding: 'utf8' });
    const stdout = capture();
    const stderr = capture();
    const end = await runScriptFile('./test.sh', [], {
      cwd,
      env,
      fileSystem: fs,
      stdout,
      stderr,
      programs: ['node'],
      spawn: () => Promise.reject(new Error('no child expected')),
    });
    let status: number | null = end.kind === 'exit' ? end.code : null;
    if (end.kind === 'exec') {
      const replaced = spawnSync(end.file, end.argv, { cwd: end.cwd, env: end.env });
      stdout.write(replaced.stdout);
      stderr.write(replaced.stderr);
      status = replaced.status;
    }
    expect([status, stdout.text(), stderr.text()]).toEqual([dash.status, dash.stdout, dash.stderr]);
  });
});

describe('preflight refuses before any effect', () => {
  it.each([
    ['sed -n p', 'shell.script.sed'],
    ["false && sed '1d'", 'shell.script.sed'],
    ['if false; then test -t 1; fi', 'shell.script.test'],
    ['case x in y) command -V unknown;; esac', 'shell.script.command'],
    ['exec >/dev/null', 'shell.script.exec'],
    ['echo one >out', 'shell.script.redirect'],
    ['if false; then cat <in; fi', 'shell.script.redirect'],
    ['cd sub', 'shell.script.cd'],
    ['sed s/a/b/ file', 'shell.script.sed'],
    ['uname -a', 'shell.script.uname'],
    ['echo "$(echo $((1)))"', 'shell.script.arithmetic'],
    // The program would take this process's descriptors, not the redirected ones.
    ['exec node t.cjs >/dev/null', 'shell.script.exec'],
    ['if true; then exec node t.cjs; fi 2>&1', 'shell.script.exec'],
    ['exec node -C prod t.cjs', 'child_process.sh.exec-node-option'],
    ['IFS=:', 'shell.script.ifs'],
    ['case x in [xy]) echo y;; esac', 'shell.script.case-class'],
    ['x=~/a', 'shell.script.tilde'],
    ['export y=a:~/b', 'shell.script.tilde'],
    ['f=out; echo x >"$f"', 'shell.script.redirect'],
    ['echo a[1]', 'shell.script.pathname'],
  ])('%s', async (tail, feature) => {
    const fs = new MemoryFsSync();
    fs.writeFileSync('/test.sh', new TextEncoder().encode(`echo early\n${tail}\n`), 0o644);
    const stdout = capture();
    await expect(
      runScriptFile('/test.sh', [], {
        cwd: '/',
        env: {},
        fileSystem: fs,
        stdout,
        stderr: capture(),
        programs: [],
        spawn: () => Promise.reject(new Error('no child expected')),
      }),
    ).rejects.toThrow(feature);
    expect(stdout.text()).toBe('');
  });

  it('refuses a file redirect known only when run, before opening it', async () => {
    const fs = new MemoryFsSync();
    fs.writeFileSync('/test.sh', new TextEncoder().encode('f=out\necho x >"$f"\n'), 0o644);
    const io = { cwd: '/', env: {}, fileSystem: fs, stdout: capture(), stderr: capture() };
    await expect(
      runScriptFile('/test.sh', [], { ...io, programs: [], spawn: () => Promise.reject() }),
    ).rejects.toThrow('shell.script.redirect');
    expect(fs.existsSync('/out')).toBe(false);
  });

  it('refuses an exec known only when run to redirect this process', async () => {
    const fs = new MemoryFsSync();
    fs.writeFileSync(
      '/test.sh',
      new TextEncoder().encode('e=\nexec $e >/dev/null\necho no\n'),
      0o644,
    );
    const stdout = capture();
    const io = { cwd: '/', env: {}, fileSystem: fs, stdout, stderr: capture() };
    await expect(
      runScriptFile('/test.sh', [], { ...io, programs: [], spawn: () => Promise.reject() }),
    ).rejects.toThrow('shell.script.exec');
    expect(stdout.text()).toBe('');
  });
});
