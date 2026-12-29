/** What a terminal's shell keeps from line to line, and what ends it. */
import { spawnSync } from 'node:child_process';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import type { VfsMutationGuard } from '@riftydev/vfs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { describe, expect, it, vi } from 'vitest';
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

  it.runIf(process.platform === 'linux')(
    'an array without its element 0 stays for the next line, as in bash',
    async () => {
      const lines = [
        "X=(a b c); command unset 'X[0]'; echo $?",
        'echo "${X[@]}|${!X[@]}|${#X[@]}|${X[0]-none}"; X+=(d)',
        'echo "${X[*]}|${!X[*]}"',
      ];
      const env = { PATH: '/bin:/usr/bin' };
      const real = spawnSync('/bin/bash', ['-c', lines.join('\n')], { encoding: 'utf8', env });
      const sh = shell();
      let stdout = '';
      for (const line of lines) stdout += (await sh.run(line)).stdout;
      expect(real.stdout).toBe('0\nb c|1 2|2|none\nb c d|1 2 3\n');
      expect(stdout).toBe(real.stdout);
    },
  );

  it('an unset variable under `set -u` ends the line, not the shell (status: `bash -c`)', async () => {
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
    await sh.run('x=keep');
    const waiting = sh.run('read x; echo no', { stdin: never, signal: controller.signal });
    controller.abort();
    expect((await waiting).exitCode).toBe(130);
    expect((await sh.run('echo $x')).stdout).toBe('keep\n');
  });

  it.each(['for i in 1 2; do break abc; done', 'for i in 1; do break 1 2; done', 'exit 1 2'])(
    '%j, a wrong operand, ends the line and not the shell (interactive bash)',
    async (line) => {
      const sh = shell();
      await sh.run('cd sub; B=2');
      expect((await sh.run(`${line}; echo no`)).stdout).toBe('');
      expect((await sh.run('echo $B; pwd')).stdout).toBe('2\n/p/sub\n');
    },
  );

  it.each(['slow', 'command slow', 'command command slow'])(
    'a supervised host waits for the end of a cancelled %j',
    async (line) => {
      const sh = shell();
      const order: string[] = [];
      let stop = (): void => {};
      const stopped = new Promise<void>((resolve) => {
        stop = resolve;
      });
      const controller = new AbortController();
      sh.registerCommand('slow', async (_args, { stdout }) => {
        controller.abort();
        await stopped;
        stdout.write('stopped\n');
        order.push('program');
        return 0;
      });
      const run = sh.run(line, { signal: controller.signal, awaitAbortSettlement: true });
      const ended = run.then(({ stdout }) => order.push(`line: ${stdout}`));
      // Every microtask of the cancelled run is done.
      await new Promise((resolve) => setImmediate(resolve));
      stop();
      await ended;
      expect(order).toEqual(['program', 'line: stopped\n']);
    },
  );

  it('a long loop holds no memory of the commands it ran', async () => {
    setFlagsFromString('--expose_gc');
    const gc = runInNewContext('gc') as () => void;
    const sh = shell();
    const heap: number[] = [];
    sh.registerCommand('heap', async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      gc();
      heap.push(process.memoryUsage().heapUsed);
      return 0;
    });
    const loop = 'for i in $n; do for j in $n; do :; command :; done; done';
    await sh.run(`n=$(seq 200); ${loop}; heap; ${loop}; heap`);
    // 80,000 commands: 37 MB with a reaction kept for each.
    // physical: observed 2 KB, margin 900× (linux-x64, WSL2, 2026-12-23)
    expect(heap[1]! - heap[0]!).toBeLessThan(2_000_000);
  }, 30_000);

  it.each([
    ["echo no; read 'a[0]' < f", undefined],
    ['echo no; set -s', 'sh'],
    ['echo no; command set -ep', 'sh'],
    ['echo no; set -i', 'sh'],
  ])('%j is refused before anything runs', async (line, shName) => {
    const out: string[] = [];
    const run = new Shell({ fileSystem: new MemoryFsSync(), ...(shName ? { shName } : {}) }).run(
      line,
      { onChunk: (chunk) => out.push(chunk) },
    );
    await expect(run).rejects.toMatchObject({ feature: 'shell.builtin-option' });
    expect(out).toEqual([]);
  });

  it('a loop of `sleep` leaves nothing on the signal of its line', async () => {
    const added = vi.spyOn(EventTarget.prototype, 'addEventListener');
    const removed = vi.spyOn(EventTarget.prototype, 'removeEventListener');
    try {
      await shell().run('for i in 1 2 3; do sleep 0; done');
      const left = new Set(added.mock.calls.map(([, listener]) => listener));
      expect(left.size).toBeGreaterThan(3);
      for (const [, listener] of removed.mock.calls) left.delete(listener);
      expect(left.size).toBe(0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('`break` in a job of a loop ends the job alone, silently', async () => {
    const sh = shell();
    const run = await sh.run('for i in 1 2; do break & echo next; done');
    await sh.dispose();
    expect(run.stderr).toBe('');
    expect(run.stdout.match(/next/gu)).toHaveLength(2);
  });

  it.each([
    ['echo hi > f', 1],
    ['set -u; echo hi > f', 1],
    ["set -eu; cat > f <<'E'\nhi $NOPE\nE", 1],
    // The text can end the line, the file emptied: as bash.
    ['set -u; V=hi; cat > f <<E\n$V\nE', 2],
  ])('%j changes the file %i time(s) behind a host guard', async (line, count) => {
    const fileSystem = new MemoryFsSync();
    let changes = 0;
    const mutationGuard: VfsMutationGuard = async (_intents, apply) => {
      changes++;
      return apply();
    };
    await new Shell({ cwd: '/', env: {}, fileSystem, mutationGuard }).run(line);
    expect(changes).toBe(count);
  });
});
