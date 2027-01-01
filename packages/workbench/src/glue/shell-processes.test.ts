import { type ProcessIO, globalProcessManager } from '@riftydev/kernel';
// A Workbench's realm has it: its own process has pid 1, as the jobs' parent here (ADR-0749).
import '@riftydev/runtime-js/builtins/process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  onNpmSignal,
  processPlace,
  processTable,
  shellProcesses,
  signalNpm,
} from './shell-processes.ts';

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

  it('an npm that catches a signal ends of the second; its scripts have ended when it hears the first', async () => {
    const [end, heard] = [vi.fn(), vi.fn()];
    const job = shellProcesses.start('npm', undefined, end);
    onNpmSignal({ pid: job.pid, replace: true }, heard);
    const script = program(job.pid, true);
    await Promise.resolve();
    shellProcesses.signal(job.pid, 'SIGTERM');
    expect(script.got).toEqual(['SIGTERM']);
    expect(heard).not.toHaveBeenCalled();
    script.handle.kill('SIGKILL');
    expect(heard.mock.calls).toEqual([['SIGTERM', true]]);
    expect(alive(job.pid)).toBe(true);
    shellProcesses.signal(job.pid, 'SIGTERM');
    expect(end.mock.calls).toEqual([['SIGTERM']]);
  });

  it('between two scripts it hears at once; a signal nobody dies of is not its', async () => {
    const [end, heard] = [vi.fn(), vi.fn()];
    const job = shellProcesses.start('npm', undefined, end);
    const release = onNpmSignal({ pid: job.pid, replace: true }, heard);
    await Promise.resolve();
    shellProcesses.signal(job.pid, 'SIGCHLD');
    expect(heard).not.toHaveBeenCalled();
    shellProcesses.signal(job.pid, 'SIGHUP');
    expect(heard.mock.calls).toEqual([['SIGHUP', true]]);
    release();
    expect(end).not.toHaveBeenCalled();
    shellProcesses.signal(job.pid, 'SIGHUP');
    expect(end.mock.calls).toEqual([['SIGHUP']]);
  });

  it('an npm below a job that is another command catches nothing: the job ends as without it', async () => {
    const [end, heard] = [vi.fn(), vi.fn()];
    const job = shellProcesses.start('npm', undefined, end);
    onNpmSignal({ pid: job.pid, replace: false }, heard);
    await Promise.resolve();
    shellProcesses.signal(job.pid, 'SIGTERM');
    expect(heard).not.toHaveBeenCalled();
    expect(end.mock.calls).toEqual([['SIGTERM']]);
  });

  it('a second signal ends an npm whose script outlives the first, and the script', async () => {
    const [end, heard] = [vi.fn(), vi.fn()];
    const job = shellProcesses.start('npm', undefined, end);
    onNpmSignal({ pid: job.pid, replace: true }, heard);
    const script = program(job.pid, true);
    await Promise.resolve();
    shellProcesses.signal(job.pid, 'SIGTERM');
    expect(alive(job.pid)).toBe(true);
    shellProcesses.signal(job.pid, 'SIGINT');
    expect(alive(job.pid)).toBe(false);
    expect(alive(script.handle.pid)).toBe(false);
    expect(end.mock.calls).toEqual([['SIGINT']]);
  });

  it('a program’s npm hears one signal, its script’s `sh` none', () => {
    const at = { pid: program(1).handle.pid, replace: true };
    const heard = vi.fn();
    expect(signalNpm(at.pid, 'SIGINT')).toBe(false);
    const release = onNpmSignal(at, heard);
    expect(signalNpm(at.pid, 'SIGINT')).toBe(true);
    expect(signalNpm(at.pid, 'SIGINT')).toBe(false);
    release();
    expect(heard.mock.calls).toEqual([['SIGINT', false]]);
    // The next install of the same process.
    onNpmSignal(at, heard);
    expect(signalNpm(at.pid, 'SIGINT')).toBe(true);
  });

  it('an npm a script line runs is of the same pid: the signal stays the outer one’s', () => {
    const at = { pid: program(1).handle.pid, replace: true };
    const [outer, inner] = [vi.fn(), vi.fn()];
    const release = onNpmSignal(at, outer);
    onNpmSignal(at, inner)();
    expect(signalNpm(at.pid, 'SIGTERM')).toBe(true);
    // After the first signal too: the second is nobody's.
    onNpmSignal(at, inner);
    expect(signalNpm(at.pid, 'SIGTERM')).toBe(false);
    release();
    expect(outer).toHaveBeenCalledOnce();
    expect(inner).not.toHaveBeenCalled();
  });

  it('a program goes under its job, or in its place when it is all of it', () => {
    expect(processPlace(undefined)).toEqual([1, {}]);
    expect(processPlace({ pid: 7, replace: false })).toEqual([7, {}]);
    expect(processPlace({ pid: 7, replace: true })).toEqual([7, { replace: true }]);
  });
});
