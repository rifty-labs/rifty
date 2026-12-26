/**
 * `kill`, `wait`, `jobs`, `$!` and the notices of jobs, as bash 5.3 answers a typed line and dash
 * 0.5.12 `sh -c`: recorded by `fixtures/jobs/capture.ts`. bash 5.2 pads the list and forgets ended
 * jobs otherwise.
 */
import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { type Answer, BASH, DASH, ENV, LINES, SESSIONS, same } from '../fixtures/jobs/oracle.ts';
import { Shell, type ShellProcesses } from '../src/index.ts';

const { bash, dash } = JSON.parse(
  readFileSync(new URL('../fixtures/jobs/answers.json', import.meta.url), 'utf8'),
) as Record<'bash' | 'dash', { readonly lines: Readonly<Record<string, Answer>> }> & {
  readonly bash: { readonly sessions: Readonly<Record<string, string>> };
};

async function rifty(line: string, shName?: string): Promise<Answer> {
  const shell = new Shell({ cwd: '/', env: ENV, shName, fileSystem: new MemoryFsSync() });
  try {
    const { exitCode, stdout, stderr } = await shell.run(line);
    return { status: exitCode, stdout: same(stdout), stderr: same(stderr) };
  } finally {
    await shell.dispose();
  }
}

async function riftyTyped(lines: readonly string[]): Promise<string> {
  const shell = new Shell({ cwd: '/', env: ENV, fileSystem: new MemoryFsSync() });
  const terminalInput = { raw: false, setRaw: () => {} };
  let text = '';
  const onChunk = (chunk: string): void => {
    text += chunk;
  };
  for (const line of lines) await shell.run(line, { isTTY: true, terminalInput, onChunk });
  await shell.dispose();
  return same(text);
}

describe('as bash', () => {
  it.concurrent.each([...LINES, ...BASH])('without a terminal: %s', async (line) => {
    expect(await rifty(line)).toEqual(bash.lines[line]);
  });

  it.concurrent.each(SESSIONS.map((lines) => [lines.join('\n'), lines] as const))(
    'typed: %s',
    async (name, lines) => {
      expect(await riftyTyped(lines)).toBe(bash.sessions[name]);
    },
  );
});

it.concurrent.each(DASH)('sh -c, as dash: %s', async (line) => {
  expect(await rifty(line, 'sh')).toEqual(dash.lines[line]);
});

it('only a lone program becomes its job: those of a function, `eval` or a file are its children', async () => {
  const fileSystem = new MemoryFsSync();
  const shell = new Shell({ cwd: '/', env: ENV, fileSystem });
  const seen: unknown[] = [];
  shell.registerCommand('seen', async (_, ctx) => {
    seen.push(ctx.process?.replace);
    return 0;
  });
  await shell.run('echo "seen; seen" > file; f() { seen; seen; }; g() { seen & wait; }');
  for (const line of ['f', 'eval "seen; seen"', '. ./file']) {
    await shell.run(`${line} & wait`);
    expect(seen.splice(0), line).toEqual([false, false]);
  }
  await shell.run('g');
  expect(seen.splice(0)).toEqual([true]);
  await shell.run('seen $(seen) & wait');
  expect(seen).toEqual([false, true]);
  await shell.dispose();
});

it('`help`, Tab and `hasCommand` know them', async () => {
  const shell = new Shell({ cwd: '/', fileSystem: new MemoryFsSync() });
  const { stdout } = await shell.run('help');
  for (const name of ['jobs', 'kill', 'wait']) {
    expect(stdout.split(/\s+/u)).toContain(name);
    expect((await shell.run(`help ${name}`)).exitCode).toBe(0);
    expect(shell.commandNames()).toContain(name);
    expect(shell.hasCommand(name)).toBe(true);
  }
  await shell.dispose();
});

it('a job that is a function, `eval` or a sourced file is a shell in the process table', async () => {
  const started: string[] = [];
  const processes: ShellProcesses = {
    list: () => [],
    signal: () => 'ESRCH',
    start: (command) => {
      started.push(command);
      return { pid: started.length, runs: () => {}, close: () => {} };
    },
  };
  const shell = new Shell({ cwd: '/', fileSystem: new MemoryFsSync(), processes });
  await shell.run('f() { :; }; f & eval : & { :; } & x=1 & sleep 0 & X=1 Y="a b" sleep 0 & wait');
  expect(started).toEqual(['bash', 'bash', 'bash', 'bash', 'sleep', 'sleep']);
  await shell.dispose();
});
