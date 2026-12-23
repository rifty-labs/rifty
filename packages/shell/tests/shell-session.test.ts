/** What a terminal's shell keeps from line to line, and what ends it. */
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

function shell(): Shell {
  const fileSystem = new MemoryFsSync();
  fileSystem.mkdirSync('/p/sub', { recursive: true });
  return new Shell({ cwd: '/p', env: { A: 'env', PATH: '/bin' }, fileSystem });
}
const SHOW = 'echo "$A|$B|$#|$?"; pwd';

describe('the terminal shell across lines', () => {
  it.each([
    ['exit 3', 3],
    ['exit', 0],
    ['set -e; false; echo no', 1],
    ['set -u; exit 300', 44],
  ])('%j ends the shell with its status; the next line runs in a new one', async (line, code) => {
    const sh = shell();
    await sh.run('cd sub; A=changed; export B=2; set -- x y; set -o pipefail');
    const ended = await sh.run(line);
    expect([ended.exitCode, ended.exit]).toEqual([code, { code, signal: null }]);
    expect((await sh.run(SHOW)).stdout).toBe('env||0|0\n/p\n');
    // Options are the new shell's.
    expect((await sh.run('false | true; echo $? $NOPE; false; echo on')).stdout).toBe('0\non\n');
    expect(sh.cwd).toBe('/p');
  });

  it('options, variables and parameters stay for the next line', async () => {
    const sh = shell();
    await sh.run('set -- x "y z"; set -o pipefail; B=1');
    expect((await sh.run('false | true; echo "$? $# $2 $B"')).stdout).toBe('1 2 y z 1\n');
    await sh.run('set -e');
    expect((await sh.run('false; echo no')).stdout).toBe('');
    expect((await sh.run('false; echo yes')).stdout).toBe('yes\n');
  });

  it('an unset variable under `set -u` ends the line, not the shell (interactive bash)', async () => {
    const sh = shell();
    const ended = await sh.run('cd sub; B=2; set -u; echo $NOPE; echo no');
    expect([ended.exitCode, ended.stdout]).toEqual([127, '']);
    expect(ended.stderr).toBe('bash: NOPE: unbound variable\n');
    expect((await sh.run('echo $B; pwd')).stdout).toBe('2\n/p/sub\n');
  });

  it('an `exit` in a job or a subshell ends only that', async () => {
    const sh = shell();
    await sh.run('B=2; exit 3 & (exit 4)');
    expect((await sh.run('echo $B')).stdout).toBe('2\n');
  });

  it.each([
    'while true; do :; done',
    'until false; do true; done; echo no',
    'for i in 1; do while :; do continue; done; done | cat',
    '(while true; do x=$(echo a); done) &>/dev/null',
  ])('Ctrl+C ends %j: a loop of builtins lets it in', async (line) => {
    const sh = shell();
    await sh.run('B=2');
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const ended = await sh.run(line, { signal: controller.signal });
    expect([ended.exitCode, ended.exit, ended.stdout]).toEqual([
      130,
      { code: null, signal: 'SIGINT' },
      '',
    ]);
    expect((await sh.run('echo $B')).stdout).toBe('2\n');
  });

  it('`read` takes one line of the terminal, and Ctrl+C leaves it', async () => {
    const sh = shell();
    const typed = [...new TextEncoder().encode('name one\nrest\n')];
    const asked: (number | undefined)[] = [];
    const stdin = {
      read: async (_signal?: AbortSignal, length?: number) => {
        asked.push(length);
        return typed.length > 0 ? new Uint8Array(typed.splice(0, length)) : null;
      },
    };
    const terminalInput = { raw: false, setRaw() {} };
    const run = await sh.run('read -p "who? " x; echo "[$x]"', { stdin, terminalInput });
    expect([run.stdout, run.stderr]).toEqual(['[name one]\n', 'who? ']);
    // The rest is the next reader's.
    expect(new TextDecoder().decode(new Uint8Array(typed))).toBe('rest\n');
    expect(new Set(asked)).toEqual(new Set([1]));

    const controller = new AbortController();
    const never = {
      read: (signal?: AbortSignal) =>
        new Promise<null>((resolve) => signal?.addEventListener('abort', () => resolve(null))),
    };
    const waiting = sh.run('read x; echo no', { stdin: never, signal: controller.signal });
    controller.abort();
    expect((await waiting).exitCode).toBe(130);
  });
});
