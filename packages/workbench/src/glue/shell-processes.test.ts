import { type ProcessIO, globalProcessManager } from '@riftydev/kernel';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { processPlace, processTable, shellProcesses } from './shell-processes.ts';

/** A program that ends when told to; `listens` for every signal it can. */
function program(ppid: number, listens = false) {
  const got: string[] = [];
  const handle = globalProcessManager.spawn(
    'node',
    (io: ProcessIO) => {
      if (listens) io.onSignal((signal) => got.push(signal) > 0);
      return new Promise<void>((resolve) => io.signal.addEventListener('abort', () => resolve()));
    },
    ppid,
  );
  return { handle, got };
}
const alive = (pid: number): boolean => shellProcesses.signal(pid, null) === 'ok';

describe('shellProcesses', () => {
  afterEach(() => {
    for (const handle of globalProcessManager.list()) handle.kill('SIGKILL');
  });

  it('a job is in the table from its `&` to its end', async () => {
    const end = vi.fn();
    const job = shellProcesses.start('sleep', undefined, end);
    expect(globalProcessManager.snapshot()).toContainEqual({
      pid: job.pid,
      ppid: 1,
      command: 'sleep',
    });
    await Promise.resolve();
    job.close();
    expect(alive(job.pid)).toBe(false);
    expect(end).not.toHaveBeenCalled();
  });

  it('a job is a shell until it runs its command; every realm lists it by its line', () => {
    const job = shellProcesses.start('bash', undefined, vi.fn());
    const row = { pid: job.pid, ppid: 1, command: 'bash' };
    expect(shellProcesses.list()).toContainEqual(row);
    job.runs('npm run dev');
    expect(processTable.list()).toContainEqual({ ...row, command: 'npm run dev' });
  });

  it('a job with nothing running ends of the signal at once', async () => {
    const end = vi.fn();
    const job = shellProcesses.start('sleep', undefined, end);
    await Promise.resolve();
    expect(shellProcesses.signal(job.pid, 'SIGCHLD')).toBe('ok');
    expect(end).not.toHaveBeenCalled();
    expect(shellProcesses.signal(job.pid, 'SIGHUP')).toBe('ok');
    expect(end.mock.calls).toEqual([['SIGHUP']]);
    expect(alive(job.pid)).toBe(false);
  });

  it("its programs' listeners run first; it ends of the first signal, with the last of them", async () => {
    const end = vi.fn();
    const job = shellProcesses.start('npm', undefined, end);
    const graceful = program(job.pid, true);
    const plain = program(job.pid);
    await Promise.resolve();
    expect(shellProcesses.signal(job.pid, 'SIGTERM')).toBe('ok');
    expect(shellProcesses.signal(job.pid, 'SIGINT')).toBe('ok');
    expect(graceful.got).toEqual(['SIGTERM', 'SIGINT']);
    expect(alive(plain.handle.pid)).toBe(false);
    expect(end).not.toHaveBeenCalled();
    graceful.handle.kill('SIGKILL');
    expect(end.mock.calls).toEqual([['SIGTERM']]);
    expect(alive(job.pid)).toBe(false);
  });

  it('a job with nothing running is no Node program: it dies of the signals Node ignores', async () => {
    for (const signal of ['SIGUSR1', 'SIGPIPE', 'SIGXFSZ'] as const) {
      const end = vi.fn();
      const job = shellProcesses.start('sleep', undefined, end);
      await Promise.resolve();
      expect(shellProcesses.signal(job.pid, signal)).toBe('ok');
      expect(end.mock.calls).toEqual([[signal]]);
    }
  });

  it('a signal that ends nothing reaches the listeners of its programs too', async () => {
    const end = vi.fn();
    const job = shellProcesses.start('npm', undefined, end);
    const server = program(job.pid, true);
    await Promise.resolve();
    for (const signal of ['SIGWINCH', 'SIGUSR1'] as const) shellProcesses.signal(job.pid, signal);
    expect(server.got).toEqual(['SIGWINCH', 'SIGUSR1']);
    server.handle.kill('SIGKILL');
    expect(end).not.toHaveBeenCalled();
    expect(alive(job.pid)).toBe(true);
  });

  it('SIGKILL takes the whole job at once', async () => {
    const end = vi.fn();
    const job = shellProcesses.start('npm', undefined, end);
    const graceful = program(job.pid, true);
    await Promise.resolve();
    expect(shellProcesses.signal(job.pid, 'SIGKILL')).toBe('ok');
    expect(end.mock.calls).toEqual([['SIGKILL']]);
    expect(graceful.got).toEqual([]);
    expect(alive(graceful.handle.pid)).toBe(false);
  });

  it('a program goes under its job, or in its place when it is all of it', () => {
    expect(processPlace(undefined)).toEqual([1, {}]);
    expect(processPlace({ pid: 7, replace: false })).toEqual([7, {}]);
    expect(processPlace({ pid: 7, replace: true })).toEqual([7, { replace: true }]);
  });
});
