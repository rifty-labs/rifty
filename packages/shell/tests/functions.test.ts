/**
 * Functions, `eval` and `.` where no live shell answers: across lines, on Ctrl+C, behind a host's
 * policy, in what rifty refuses by name. What bash and dash print is control-flow-live.test.ts.
 */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell, type ShellOptions } from '../src/index.ts';

function shell(options: ShellOptions = {}, files: Readonly<Record<string, string>> = {}) {
  const fileSystem = new MemoryFsSync();
  fileSystem.loadFixture({ '/w/keep': '', ...files });
  const execSh = async (): Promise<number> => 0;
  return { fileSystem, sh: new Shell({ cwd: '/w', env: {}, fileSystem, execSh, ...options }) };
}

it('sourcing successful commands does not read the script prefix for every line', async () => {
  const script = 'echo ok\ncommand echo ok\n'.repeat(128);
  const { sh } = shell({}, { '/w/run.sh': script });
  const { slice } = String.prototype;
  let prefixChars = 0;
  String.prototype.slice = function (start, end) {
    const part = slice.call(this, start, end);
    if (start === 0 && this === script) prefixChars += part.length;
    return part;
  };
  try {
    expect(await sh.run('. ./run.sh')).toMatchObject({
      exitCode: 0,
      stdout: 'ok\n'.repeat(256),
      stderr: '',
    });
  } finally {
    String.prototype.slice = slice;
  }
  expect(prefixChars).toBeLessThanOrEqual(script.length);
});

describe('a terminal keeps functions', () => {
  it('to the next line, and names them on Tab, until `exit`', async () => {
    const { sh } = shell();
    await sh.run('greet() {\n  echo "hi $1"\n}');
    expect((await sh.run('greet you')).stdout).toBe('hi you\n');
    expect(sh.complete('gre', 3)?.items).toContainEqual({ value: 'greet ', display: 'greet' });
    await sh.run('exit');
    expect((await sh.run('greet you')).exitCode).toBe(127);
  });

  it('Ctrl+C in one: its variables are as before the call', async () => {
    const { sh } = shell();
    let started!: () => void;
    const running = new Promise<void>((resolve) => {
      started = resolve;
    });
    sh.registerCommand('hang', () => {
      started();
      return new Promise<number>(() => {});
    });
    await sh.run('a=out; f() { local a=in; hang; }');
    const abort = new AbortController();
    const run = sh.run('f x; echo late', { signal: abort.signal });
    await running;
    abort.abort();
    expect(await run).toMatchObject({ exitCode: 130, stdout: '' });
    expect((await sh.run('echo $a $#')).stdout).toBe('out 0\n');
  });

  it.each(['. /dev/stdin', 'eval "a=in; . /dev/stdin"'])(
    'Ctrl+C ends %j that waits for the terminal, and takes back its own assignment',
    async (line) => {
      const { sh } = shell();
      let reading!: () => void;
      const asked = new Promise<void>((resolve) => {
        reading = resolve;
      });
      const read = (signal?: AbortSignal) =>
        new Promise<null>((resolve) => {
          signal?.addEventListener('abort', () => resolve(null));
          reading();
        });
      await sh.run('a=out');
      const abort = new AbortController();
      const run = sh.run(`a=own ${line}; echo late`, { stdin: { read }, signal: abort.signal });
      await asked;
      abort.abort();
      expect(await run).toMatchObject({ exitCode: 130, stdout: '' });
      expect((await sh.run('echo $a')).stdout).toBe('out\n');
    },
  );

  it('Ctrl+C in `. /dev/stdin` leaves what is typed next to the next command', async () => {
    const { sh } = shell();
    // As a terminal's: a read waits in line for the next bytes until its signal takes it back.
    const waiting = new Set<(bytes: Uint8Array | null) => void>();
    const read = (signal?: AbortSignal) =>
      new Promise<Uint8Array | null>((resolve) => {
        waiting.add(resolve);
        signal?.addEventListener('abort', () => {
          if (waiting.delete(resolve)) resolve(null);
        });
      });
    const abort = new AbortController();
    const run = sh.run('. /dev/stdin', { stdin: { read }, signal: abort.signal });
    await expect.poll(() => waiting.size).toBe(1);
    abort.abort();
    expect((await run).exitCode).toBe(130);
    expect(waiting.size).toBe(0);
  });

  it.each([
    'f() { [ $1 = 0 ] || { f $(($1-1)); f $(($1-1)); }; }; f 60',
    "f() { [ $1 = 0 ] || eval 'f $(($1-1)); f $(($1-1))'; }; f 60",
  ])('Ctrl+C ends calls inside calls: %s', async (line) => {
    const { sh } = shell();
    const run = await sh.run(`${line}; echo late`, { signal: AbortSignal.timeout(60) });
    expect(run).toMatchObject({ exitCode: 130, stdout: '' });
  });

  it('is in the lookup a host asks', async () => {
    const { sh } = shell();
    await sh.run('greet() { :; }');
    expect(sh.hasCommand('greet')).toBe(true);
  });

  it('and the session under `set -e`, past an unset variable in a file', async () => {
    const { sh } = shell({}, { '/w/conf': ': "${API_URL:?missing}"\n' });
    await sh.run('x=keep; f() { echo "$x"; }; set -eu');
    expect((await sh.run('. ./conf || echo no')).stderr).toBe('./conf: line 1: API_URL: missing\n');
    expect((await sh.run('f')).stdout).toBe('keep\n');
  });

  it("a function typed in is bash's `main` source", async () => {
    const { sh } = shell();
    await sh.run('f() { echo "$FUNCNAME $BASH_SOURCE"; }');
    expect((await sh.run('f')).stdout).toBe('f main\n');
  });

  it('Ctrl+C ends one that never returns', async () => {
    const { sh } = shell();
    await sh.run('f() { while :; do g; done; }; g() { :; }');
    expect((await sh.run('f', { signal: AbortSignal.timeout(60) })).exitCode).toBe(130);
  });

  it.each(['f() { f; }; f; echo no', 'x=\'eval "$x"\'; eval "$x"; echo no'])(
    'one that calls itself without end is an error of the line: %s',
    async (line) => {
      const { sh } = shell();
      const run = await sh.run(`X=1; ${line}`);
      expect(run).toMatchObject({ exitCode: 1, stdout: '' });
      expect(run.stderr).toMatch(
        /^bash: \w+: maximum function nesting level exceeded \(5000\)\n$/u,
      );
      expect((await sh.run('echo $X')).stdout).toBe('1\n');
    },
  );
});

describe('a text that is no syntax', () => {
  it.each([
    [
      "eval 'echo a; )'",
      "bash: eval: line 1: syntax error near unexpected token `)'\nbash: eval: line 1: `echo a; )'\n",
    ],
    ['. ./bad.sh', './bad.sh: line 3: syntax error: unexpected end of file\n'],
  ])('does not run, and the line goes on: %s', async (line, stderr) => {
    const { sh } = shell({}, { '/w/bad.sh': 'echo first\nif\n' });
    expect(await sh.run(`${line}; echo "st $?"`)).toMatchObject({ stdout: 'st 2\n', stderr });
  });

  it('ends a dash', async () => {
    const { sh } = shell({ shName: 'sh' });
    const run = await sh.run("eval 'echo a; )'; echo no");
    expect(run).toMatchObject({ exitCode: 2, stdout: '' });
    expect(run.stderr).toMatch(/^sh: 1: eval: Syntax error: "\)" unexpected\n$/u);
    expect(await sh.run("command eval ')'; echo $?")).toMatchObject({ stdout: '2\n' });
  });

  it('what rifty lacks in it is refused by name', async () => {
    const { sh } = shell({}, { '/w/lib.sh': 'echo first\n[[ a = a ]]\n' });
    await expect(sh.run("eval 'trap - EXIT'")).rejects.toMatchObject({ feature: 'shell.builtin' });
    await expect(sh.run('. ./lib.sh')).rejects.toMatchObject({
      feature: 'shell.compound-command',
      message: expect.stringContaining('./lib.sh: line 2: `[[`'),
    });
  });

  it.each([
    'f() { local a=(x y); }; f',
    'local -a a=(x y)',
    'export a=(x y)',
    'declare -a a=(x y)',
    'readonly a=(x)',
    'f() { local a[0]=x; }; f',
    'f() { echo "${FUNCNAME[1]}"; }; f',
    'echo "${#FUNCNAME[@]}"',
    'echo "${FUNCNAME[0]:=x}"',
  ])('an array is, before anything runs: %s', async (line) => {
    const { sh, fileSystem } = shell();
    await expect(sh.run(`echo w > /w/ran; ${line}`)).rejects.toMatchObject({
      feature: 'shell.array',
    });
    expect(fileSystem.existsSync('/w/ran')).toBe(false);
  });

  it('a `+` option of `local` is, before anything runs', async () => {
    const { sh, fileSystem } = shell();
    const run = sh.run('echo w > /w/ran; f() { local +x a; }; f');
    await expect(run).rejects.toMatchObject({ feature: 'shell.builtin-option' });
    expect(fileSystem.existsSync('/w/ran')).toBe(false);
  });

  it('a job in `PS4` is, where the host has none', async () => {
    const { sh } = shell({ allowBackground: false });
    await expect(sh.run("PS4='$(echo a &) '; set -x; echo b")).rejects.toMatchObject({
      feature: 'shell.background',
    });
  });

  it.each(["set -eu; PS4='$nope '", "set -e; PS4='$((1/0)) '"])(
    'a `PS4` that fails under `set -e` is: %s',
    async (line) => {
      const { sh } = shell();
      const run = sh.run(`${line}; set -x; echo a > /w/ran`);
      await expect(run).rejects.toMatchObject({ feature: 'shell.prompt' });
    },
  );

  it("a prompt's escapes in `PS4` are", async () => {
    const { sh } = shell();
    await expect(sh.run("PS4='+\\t '; set -x; echo a")).rejects.toMatchObject({
      feature: 'shell.prompt-escape',
    });
  });

  it.each(["PS4='+\\t '; set -x; a=1", "set -x; PS4='+\\t '; (:)", "set -eux; PS4='$nope '; :"])(
    'the lines after a refused `PS4` run, untraced: %s',
    async (line) => {
      const { sh } = shell();
      await sh.run('a=kept');
      await expect(sh.run(line)).rejects.toThrow('PS4');
      expect(await sh.run('echo $a')).toMatchObject({ stdout: 'kept\n', stderr: '' });
    },
  );
});

// bash 5.3 live; CI's 5.2 puts the character itself between quotes.
it('`set -x` writes a control character so that it is seen', async () => {
  const run = await shell().sh.run(
    'set -x; echo "tab\tx" "nl\nx" "it\'s\tx" > /dev/null; X="a\tb"',
  );
  expect(run.stderr).toBe("+ echo $'tab\\tx' $'nl\\nx' $'it\\'s\\tx'\n+ X=$'a\\tb'\n");
});

describe('sh -c takes $0, parameters and options', () => {
  it.each([
    [`sh -c 'echo "$0 $1 $# $@"' _ a "b c"`, '_ a 2 a b c\n', ''],
    ["sh -c 'echo $0'; sh -c 'shift; echo $1' _ a b", 'sh\nb\n', ''],
    ["sh -c 'cd nope' foo", '', "cd: can't cd to nope\n"],
    ["sh -c 'export 1a' foo", '', 'foo: 1: export: 1a: bad variable name\n'],
    ["sh -ec 'false; echo no'; echo $?", '1\n', ''],
    [
      "sh -xc 'echo a' ; sh -uc 'echo $NO; echo b'; echo $?",
      'a\n2\n',
      '+ echo a\nsh: 1: NO: parameter not set\n',
    ],
    ["sh -o errexit -c 'false; echo no' x y; echo $?", '1\n', ''],
  ])('%s', async (line, stdout, stderr) => {
    expect(await shell().sh.run(line)).toMatchObject({ stdout, stderr });
  });
});

describe('a host', () => {
  it("its policy sees what a function runs, not the function's name", async () => {
    const seen: string[] = [];
    const { sh } = shell({ assertCommand: (name) => seen.push(name) });
    await sh.run("f() { true; eval 'echo a'; }; f");
    expect(seen).toEqual(['true', 'eval', 'echo']);
  });

  it('its guard sees one write of a function in the place of `cat`', async () => {
    const writes: string[] = [];
    const { sh, fileSystem } = shell({
      mutationGuard: async (mutations, apply) => {
        writes.push(...mutations.map(({ kind }) => kind));
        return await apply();
      },
    });
    await sh.run('n=0; cat() { n=$((n + 1)); echo "mine $n"; }; cat > out <<< hi');
    expect(new TextDecoder().decode(fileSystem.readFileBytesSync('/w/out'))).toBe('mine 1\n');
    expect(writes).toEqual(['write', 'write']);
  });

  it('a job started in a function says its lines right', async () => {
    const { sh } = shell({ shName: 'sh' }, { '/w/lib.sh': 'job() {\n\n  export 1a &\n}\n' });
    const run = await sh.run('. ./lib.sh; job | cat');
    expect(run.stderr).toBe('sh: 3: export: 1a: bad variable name\n');
  });
});
