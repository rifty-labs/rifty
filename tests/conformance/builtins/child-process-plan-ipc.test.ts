import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Readable } from '../../../packages/io/src/streams/host.ts';
import { globalProcessManager } from '../../../packages/kernel/src/process-manager.ts';
import { installChildCommandExecutor } from '../../../packages/runtime-js/src/builtins/child_process-commands.ts';
import { exec, fork, spawn } from '../../../packages/runtime-js/src/builtins/child_process.ts';
import { resetSyncMirror } from '../../../packages/runtime-js/src/builtins/fs-sync-mirror.ts';
import { writeFileSync } from '../../../packages/runtime-js/src/builtins/fs.ts';
import { createShellChildCommands } from '../../../packages/shell/src/child-commands.ts';

interface PublicChildShape {
  readonly stdin: unknown;
  readonly stdout: unknown;
  readonly stderr: unknown;
  readonly stdio: readonly unknown[];
  readonly send?: unknown;
  readonly disconnect?: unknown;
  readonly connected: boolean;
  readonly channel: unknown;
}

function readExec(
  command: string,
): Promise<{ error: (Error & { code?: number }) | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    // cwd: the test host's process.cwd() is not in the VFS.
    exec(command, { cwd: '/' }, (error, stdout, stderr) => {
      resolve({ error: error as (Error & { code?: number }) | null, stdout, stderr });
    });
  });
}

afterEach(() => {
  for (const handle of globalProcessManager.list()) handle.kill('SIGTERM');
  resetSyncMirror();
});

describe('child_process validated stdio + optional default-JSON IPC plan', () => {
  it('rejects duplicate fork IPC before publishing a PID', () => {
    writeFileSync('/empty.js', '');
    const before = globalProcessManager.list().length;
    let error: unknown;

    try {
      fork('/empty.js', [], {
        stdio: ['pipe', 'pipe', 'pipe', 'ipc', 'ipc'],
      } as never);
    } catch (caught) {
      error = caught;
    }
    const after = globalProcessManager.list().length;

    expect(error).toMatchObject({
      name: 'Error',
      code: 'ERR_IPC_ONE_PIPE',
      message: 'Child process can have only one IPC pipe',
    });
    expect(after).toBe(before);
  });

  it('refuses IPC over a standard stream and extra pipes by name', () => {
    for (const fd of [0, 1, 2]) {
      const stdio = ['pipe', 'pipe', 'pipe'];
      stdio[fd] = 'ipc';
      expect(() => spawn('node', ['kid.js'], { stdio })).toThrow(/child_process.spawn.stdio/);
    }
    // Node skips holes but passes the original fd to the child. Sending there fails.
    const sparse = ['pipe', 'pipe', 'pipe'];
    sparse[4] = 'ipc';
    expect(() => spawn('node', ['kid.js'], { stdio: sparse })).toThrow(/child_process.spawn.stdio/);
    const stdio = ['pipe', 'pipe', 'pipe', 'ipc', 'pipe'];
    expect(() => spawn('node', ['kid.js'], { stdio })).toThrow(/pipe at fd 4/);
  });

  it('keeps plain spawn IPC-absent and gives nodemon fork four null stdio slots', () => {
    writeFileSync('/empty.js', '');
    const plain = spawn('node', ['/empty.js']) as unknown as PublicChildShape;
    expect(typeof plain.send).toBe('undefined');
    expect(typeof plain.disconnect).toBe('undefined');
    expect(plain.connected).toBe(false);
    expect(typeof plain.channel).toBe('undefined');

    const forked = fork('/empty.js', [], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    } as never) as unknown as PublicChildShape;

    expect([forked.stdin, forked.stdout, forked.stderr]).toEqual([null, null, null]);
    expect(forked.stdio).toEqual([null, null, null, null]);
    expect(forked.connected).toBe(true);
    expect(typeof forked.send).toBe('function');
    const forkIpc = forked as {
      send(...args: unknown[]): boolean;
      channel: { ref(): void; unref(): void };
    };
    expect(() => forkIpc.send({}, new Readable())).toThrow(/child_process\.send\.handle/);
    expect([forkIpc.channel.ref(), forkIpc.channel.unref()]).toEqual([undefined, undefined]);

    const input = new Readable({ read() {} });
    const output = { write: (_chunk: unknown) => true };
    const explicit = spawn('node', ['/empty.js'], {
      stdio: [input, output, output],
    } as never) as unknown as PublicChildShape;
    expect([explicit.stdin, explicit.stdout, explicit.stderr]).toEqual([null, null, null]);
    expect(explicit.stdio).toEqual([null, null, null]);
  });

  it('uses Node default JSON both ways and recovers after a circular send', async () => {
    writeFileSync(
      '/echo.js',
      `const p = typeof __process === 'undefined' ? process : __process;
       const onMessage = typeof p.onMessage === 'function'
         ? (handler) => p.onMessage(handler)
         : (handler) => p.on('message', handler);
       p.send({ fromChild: 1, drop() {} });
       onMessage((message) => p.send(message));`,
    );
    const child = fork('/echo.js') as unknown as PublicChildShape & {
      on(event: string, listener: (value: unknown) => void): void;
      send(value: unknown): boolean;
      disconnect(): void;
    };
    const replies: unknown[] = [];
    child.on('message', (message) => replies.push(message));
    await Promise.resolve();
    await Promise.resolve();

    expect(child.send({ keep: 1, drop() {} })).toBe(true);
    const circular: { self?: unknown } = {};
    circular.self = circular;
    expect(() => child.send(circular)).toThrow(/circular/i);
    expect(child.send({ after: true })).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 25));

    expect(replies).toEqual([{ fromChild: 1 }, { keep: 1 }, { after: true }]);
    child.disconnect();
    expect(child.connected).toBe(false);
  });
});

describe('child_process finite ps/kill gap siblings', () => {
  // exec runs `/bin/sh -c`: the shell a host installs (Workbench, parity harness).
  beforeAll(() =>
    installChildCommandExecutor(
      createShellChildCommands({
        processes: {
          list: () => globalProcessManager.snapshot(),
          signal: (pid, signal) => globalProcessManager.signal(pid, signal),
        },
      }),
    ),
  );
  afterAll(() => installChildCommandExecutor(null));

  it('refuses an IPC fd for a non-Node command at spawn', () => {
    writeFileSync('/run.sh', '#!/bin/sh\necho bad');
    const stdio = ['pipe', 'pipe', 'pipe', 'ipc'];
    for (const [file, ...args] of [
      ['sh', '-c', 'echo bad'],
      ['sh', '/run.sh'],
      ['/run.sh'],
      ['git', 'status'],
    ] as const) {
      expect(() => spawn(file, args, { cwd: '/', stdio })).toThrow(
        /child_process.spawn.ipc-command/,
      );
    }
  });

  it.each(['ps -ef', 'ps -A -o pid,comm', 'ps aux'])(
    'keeps unsupported exec form %s loud instead of reporting ENOENT',
    async (command) => {
      const result = await readExec(command);

      expect(result.error?.code).toBe(1);
      expect(result.stderr).toMatch(/NotImplementedError.*child_process.*ps/i);
      expect(result.stderr).not.toMatch(/ENOENT/i);
    },
  );

  it('prints the columns ps -o names, in its order', async () => {
    const { error, stdout, stderr } = await readExec('ps -A -o pid,ppid');

    expect({ error, stderr }).toEqual({ error: null, stderr: '' });
    // The width of a column follows the machine's pid_max, its place the line.
    const rows = stdout
      .trimEnd()
      .split('\n')
      .map((row) => row.trim().split(/ +/));
    expect(rows[0]).toEqual(['PID', 'PPID']);
    expect(rows).toContainEqual(['1', '0']);
  });

  it('keeps the spawn sibling of unsupported ps formats equally loud', async () => {
    const child = spawn('ps', ['-ef']);
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk as Uint8Array);
    });
    const code = await new Promise<number | null>((resolve) => {
      child.on('close', (value) => resolve(value as number | null));
    });
    await Promise.resolve();

    expect(code).toBe(1);
    expect(stderr).toMatch(/NotImplementedError.*child_process.*ps/i);
    expect(stderr).not.toMatch(/ENOENT/i);
  });

  // `kill` as a program is procps 4.0.4's.
  it.each([
    [['-TERM', '2147483646'], 'kill: (2147483646): No such process\n'],
    [['-USR2', '1'], 'kill: (1): Operation not permitted\n'],
    [['-USR2'], '\nUsage:\n kill [options] <pid> [...]\n'],
    [['x'], "kill: failed to parse argument: 'x'\n"],
  ])('spawn(`kill`, %j) answers as procps', async (args, text) => {
    const child = spawn('kill', args);
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += new TextDecoder().decode(chunk as Uint8Array);
    });
    const code = await new Promise((resolve) => child.on('close', resolve));

    expect(code).toBe(1);
    expect(stderr).toBe(text);
  });

  // Node 24 on Linux: dash stays under its command, so its own line matches.
  it('pgrep and pkill from a program: not itself, but the sh exec runs them in', async () => {
    const spawned = spawn('pgrep', ['-f', 'some-server']);
    expect(await new Promise((resolve) => spawned.on('close', resolve))).toBe(1);
    expect((await readExec('pgrep -af some-server')).stdout).toMatch(
      /^\d+ \/bin\/sh -c pgrep -af some-server\n$/u,
    );
    expect((await readExec('pkill -f some-server')).error).toMatchObject({
      code: null,
      signal: 'SIGTERM',
    });
  });

  // sh's own `kill` runs under exec; as dash 0.5.12, an empty line after a kill(2) error included.
  it.each([
    ['kill -TERM 2147483646', 1, 'kill: No such process\n\n'],
    ['kill -USR2 1', 1, 'kill: Operation not permitted\n\n'],
    [
      'kill -USR2',
      2,
      'kill: Usage: kill [-s sigspec | -signum | -sigspec] [pid | job]... or\nkill -l [exitstatus]\n',
    ],
  ])('exec %s answers as dash', async (command, code, text) => {
    const result = await readExec(command);

    expect(result.error?.code).toBe(code);
    expect(result.stderr).toBe(`/bin/sh: 1: ${text}`);
  });

  it("a missing command under exec is the shell's 127, as Node", async () => {
    const result = await readExec('definitely-not-a-command');

    // Node (dash): 127, `/bin/sh: 1: definitely-not-a-command: not found`; wording: backlog shell/sh-not-found-diagnostic.
    expect(result.error?.code).toBe(127);
    expect(result.stderr).toContain('definitely-not-a-command');
    expect(result.error?.message).not.toMatch(/NotImplementedError/i);
  });
});
