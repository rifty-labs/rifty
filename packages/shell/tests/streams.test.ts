/** Descriptors over time: what a line's reader, file and terminal see while its programs run. */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell, type ShellOptions } from '../src/index.ts';
import type { CommandContext } from '../src/types.ts';

const dec = new TextDecoder();

/** A shell whose `prog` writes on both streams, waits for `finish()`, writes again. */
function running(options: ShellOptions = {}) {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/t', { recursive: true });
  const shell = new Shell({ cwd: '/t', fileSystem: fs, ...options });
  let finish = (): void => {};
  let begun = (): void => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const started = new Promise<void>((resolve) => {
    begun = resolve;
  });
  shell.registerCommand('prog', async (_args, ctx) => {
    ctx.stdout.write('out1\n');
    ctx.stderr.write('err1\n');
    begun();
    await Promise.race([
      done,
      new Promise<void>((resolve) =>
        ctx.signal?.addEventListener('abort', () => resolve(), { once: true }),
      ),
    ]);
    if (ctx.signal?.aborted) return 130;
    ctx.stdout.write('out2\n');
    ctx.stderr.write('err2\n');
    return 3;
  });
  const read = (name: string): string => dec.decode(fs.readFileBytesSync(`/t/${name}`));
  return { shell, fs, read, started, finish: () => finish() };
}

describe('output reaches where it goes as the program writes it', () => {
  it('`2>&1` shows both streams in order while the program runs', async () => {
    const { shell, started, finish } = running();
    const shown: string[] = [];
    const run = shell.run('prog 2>&1', { onChunk: (text, stream) => shown.push(stream, text) });
    await started;
    expect(shown).toEqual(['stdout', 'out1\n', 'stdout', 'err1\n']);
    finish();
    expect(await run).toMatchObject({
      exitCode: 3,
      stdout: 'out1\nerr1\nout2\nerr2\n',
      stderr: '',
    });
  });

  it.each([
    ['{ prog; } 2>&1', 'out1\nerr1\n'],
    ['( prog )', 'out1\nerr1\n'],
    ['if prog; then :; fi', 'out1\nerr1\n'],
    ['X=$(prog)', 'err1\n'],
    ['prog | cat', 'err1\n'],
  ])('`%s` shows what goes to the terminal while the program runs', async (line, text) => {
    const { shell, started, finish } = running();
    const shown: string[] = [];
    const run = shell.run(line, { onChunk: (chunk) => shown.push(chunk) });
    await started;
    expect(shown.join('')).toBe(text);
    finish();
    await run;
  });

  it('a file holds what is written so far', async () => {
    const { shell, read, started, finish } = running();
    const run = shell.run('prog > log 2>&1');
    await started;
    expect(read('log')).toBe('out1\nerr1\n');
    finish();
    await run;
    expect(read('log')).toBe('out1\nerr1\nout2\nerr2\n');
  });

  it('two opens of one file write at their own offsets, `>>` at the end', async () => {
    const { shell, read, finish } = running();
    finish();
    await shell.run('prog > one 2> one');
    expect(read('one')).toBe('err1\nerr2\n');
    await shell.run('prog >> both 2>> both');
    expect(read('both')).toBe('out1\nerr1\nout2\nerr2\n');
  });

  it("a pipeline waits for a background job that holds its pipe, as the pipe's reader does", async () => {
    const { shell, started, finish } = running();
    const run = shell.run('{ prog & echo first; } | cat');
    await started;
    finish();
    // A subshell tells of no job, and the terminal's `jobs` does not list it.
    expect((await run).stdout).toBe('out1\nfirst\nout2\n');
    expect((await shell.run('jobs')).stdout).toBe('');
  });

  it('a job that redirected the pipe away does not hold its reader', async () => {
    const { shell, started, finish } = running();
    const run = shell.run('echo "$(F=log; prog $(cat /dev/null) > "$F" 2>&1 & echo ready)"');
    await started;
    expect((await run).stdout).toBe('ready\n');
    finish();
    await shell.dispose();
  });

  it.each([
    '{ fd=1; (tick; echo ready) >&$fd & } | cat',
    '{ fd=1; (tick; echo ready >&2) 2>&$fd >/dev/null & } | cat',
    '{ (tick; echo ready) > /dev/stdout & } | cat',
    'echo "$( { tick; echo ready; } 2>/dev/null & )"',
    'echo "$(F=log; tick > "$F" $(cat < in) & echo ready)"',
  ])(
    'a job holds the pipes its descriptors are, as its redirects made them: `%s`',
    async (line) => {
      const { shell } = running();
      shell.registerCommand('tick', () => new Promise((resolve) => setTimeout(resolve, 1, 0)));
      await shell.run('echo > in');
      expect((await shell.run(line)).stdout).toBe('ready\n');
    },
  );

  it('a job another job started holds the pipe too', async () => {
    const { shell } = running();
    shell.registerCommand('tick', () => new Promise((resolve) => setTimeout(resolve, 1, 0)));
    const line = 'echo "$( { tick; { tick; echo nested; } & } & echo first)"';
    expect((await shell.run(line)).stdout).toBe('first\nnested\n');
  });
});

describe('a file behind an asynchronous host guard', () => {
  it.each(['{ echo ok; } 2> err < missing', 'cat 2> err < missing'])(
    'holds the diagnostic of the redirect that failed after it: `%s`',
    async (line) => {
      const { shell } = running({
        mutationGuard: async (_intents, apply) => {
          await new Promise((resolve) => setTimeout(resolve, 1));
          return apply();
        },
      });
      expect((await shell.run(`${line}; cat err`)).stdout).toBe(
        'bash: missing: No such file or directory\n',
      );
    },
  );

  // The Workbench publishes each mutation, and a dev server's watcher reads what is there between two.
  const watched = (refuse = false) => {
    const seen: string[] = [];
    const at = running({
      mutationGuard: async (_intents, apply) => {
        if (refuse) throw new Error('read-only project');
        const value = await apply();
        seen.push(at.read('f'));
        return value;
      },
    });
    at.fs.writeFileSync('/t/f', new TextEncoder().encode('old\n'));
    return { ...at, seen };
  };
  const WHOLE = [
    ["printf 'new\\n' > f", 'new\n'],
    ['echo new >| f', 'new\n'],
    ['cat > f <<EOF\nnew\nmore\nEOF', 'new\nmore\n'],
    ['cat <<< new > f', 'new\n'],
    ['{ true; echo new > f; }', 'new\n'],
    ['echo -n > f', ''],
  ] as const;

  it.each(WHOLE)('a command that reads no file is one change: %j', async (line, text) => {
    const { shell, seen } = watched();
    expect((await shell.run(line)).exitCode).toBe(0);
    expect(seen).toEqual([text]);
  });

  it.each(WHOLE)('refused by the host, it leaves the old text: %j', async (line) => {
    const { shell, read } = watched(true);
    const result = await shell.run(line);
    expect(result).toMatchObject({ exitCode: 1, stdout: '' });
    expect(result.stderr).toBe('bash: redirect write failed: f: read-only project [EREDIRECT]\n');
    expect(read('f')).toBe('old\n');
  });

  it("a host's own `echo` runs as any command: the file is open before it starts", async () => {
    const { shell, read, seen } = watched();
    shell.registerCommand('echo', async (_args, ctx) => {
      ctx.stdout.write(`[${read('f')}]`);
      return 0;
    });
    await shell.run('echo > f');
    expect(seen).toEqual(['', '[]']);
  });

  it('so does one registered while the line starts', async () => {
    const { shell, read, seen } = watched();
    const run = shell.run('echo > f');
    shell.registerCommand('echo', async (_args, ctx) => {
      ctx.stdout.write(`[${read('f')}]`);
      return 0;
    });
    await run;
    expect(seen).toEqual(['', '[]']);
  });

  it('so does another program a link of that name leads to', async () => {
    const { shell, fs, read } = running({
      binSh: true,
      mutationGuard: async (_intents, apply) => apply(),
    });
    fs.symlinkSync('/bin/find', '/t/cat');
    await shell.run('PATH=.:/bin cat > listing <<EOF\nunread\nEOF');
    expect(read('listing')).toContain('./listing\n');
  });

  it.each(WHOLE)('stopped while the host writes, it is 130: %j', async (line) => {
    const stop = new AbortController();
    const { shell } = running({
      mutationGuard: async (_intents, apply) => {
        stop.abort();
        return apply();
      },
    });
    expect((await shell.run(line, { signal: stop.signal })).exitCode).toBe(130);
  });

  it('a command that prints nothing writes nothing to a device', async () => {
    const { shell, seen } = watched();
    await shell.run("{ printf '' > /dev/stdout; } > f");
    expect(seen).toEqual(['']);
  });

  it('keeps the order and every byte; the next command reads the whole file', async () => {
    const { shell, finish } = running({
      mutationGuard: async (_intents, apply) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return apply();
      },
    });
    finish();
    expect((await shell.run('prog > log 2>&1; cat log')).stdout).toBe('out1\nerr1\nout2\nerr2\n');
  });

  it('opens a target before the command starts, so a refused one never runs it', async () => {
    let ran = false;
    const { shell } = running({
      mutationGuard: async () => {
        throw new Error('read-only project');
      },
    });
    shell.registerCommand('mark', async () => {
      ran = true;
      return 0;
    });
    const result = await shell.run('mark > log; echo "after $?"');
    expect(ran).toBe(false);
    expect(result.stdout).toBe('after 1\n');
    expect(result.stderr).toContain('log: read-only project');
  });

  it('a write the host refuses midway is loud and fails the command', async () => {
    let writes = 0;
    const { shell, finish, read } = running({
      mutationGuard: async (_intents, apply) => {
        writes += 1;
        if (writes > 2) throw new Error('quota');
        return apply();
      },
    });
    finish();
    const result = await shell.run('prog > log; echo "after $?"');
    expect(result.stdout).toBe('after 1\n');
    expect(result.stderr).toContain('prog: redirect write failed: log: quota [EREDIRECT]');
    expect(read('log')).toBe('out1\n');
  });
});

describe('Ctrl+C', () => {
  it.each(['prog 2>&1', 'prog > log 2>&1', '{ prog; } 2>/dev/null', 'prog | cat', 'X=$(prog)'])(
    'ends `%s`, and nothing after it runs',
    async (line) => {
      const { shell, started } = running();
      const stop = new AbortController();
      const run = shell.run(`${line}; echo after`, { signal: stop.signal });
      await started;
      stop.abort();
      const result = await run;
      expect(result).toMatchObject({ exitCode: 130, exit: { code: null, signal: 'SIGINT' } });
      expect(result.stdout).not.toContain('after');
      expect((await shell.run('echo "$?"')).stdout).toBe('130\n');
    },
  );

  it('while a substitution waits for its job, the command it is for does not start', async () => {
    const { shell, started } = running();
    let ran = false;
    shell.registerCommand('mark', async () => {
      ran = true;
      return 0;
    });
    const stop = new AbortController();
    const run = shell.run('mark "$(prog & echo f)"', { signal: stop.signal });
    await started;
    await new Promise((resolve) => setTimeout(resolve, 5));
    stop.abort();
    expect(await run).toMatchObject({ exitCode: 130, exit: { code: null, signal: 'SIGINT' } });
    expect(ran).toBe(false);
    await shell.dispose();
  });
});

describe('which streams are the terminal', () => {
  it.each([
    ['probe', true, true],
    ['probe > f', false, true],
    ['probe 2> f', true, false],
    ['probe 2>&1 | cat', false, false],
    ['probe | cat', false, true],
    ['probe |& cat', false, false],
    ['probe &> f', false, false],
    ['probe > f 1>&2', true, true],
    ['probe 2>&1 > f', false, true],
    ['{ probe; } 2>/dev/null', true, false],
    ['X=$(probe)', false, true],
    ['probe > /dev/stderr', true, true],
  ])('%s', async (line, stdout, stderr) => {
    const { shell } = running();
    let seen: CommandContext | undefined;
    shell.registerCommand('probe', async (_args, ctx) => {
      seen = ctx;
      return 0;
    });
    await shell.run(line, { isTTY: true });
    expect([seen?.isTTY, seen?.stderrIsTTY]).toEqual([stdout, stderr]);
  });
});
