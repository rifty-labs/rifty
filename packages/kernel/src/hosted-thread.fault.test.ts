import { expect, it } from 'vitest';
import { ProcessManager } from './process-manager.ts';

it("a signal and a kill for a thread's child go by the thread's route, until the thread is out", () => {
  const manager = new ProcessManager();
  const sent: unknown[] = [];
  const leave = manager.hostThread({
    pid: 7,
    ppid: 1,
    cwd: '/',
    context: { callerPid: 7, detached: new AbortController().signal },
    end() {},
    route: {
      emit: () => false,
      controlKill: (pid, signal) => sent.push(['kill', pid, signal]) > 0,
      controlSignal: (pid, signal) => sent.push(['signal', pid, signal]) > 0,
    },
  });
  manager.signalHosted(99, 'SIGTERM');
  // Not of this table: whoever asks looks there again.
  expect(manager.kill(99, 'SIGKILL')).toBe(false);
  leave();
  manager.signalHosted(99, 'SIGINT');
  manager.kill(99);
  expect(sent).toEqual([
    ['signal', 99, 'SIGTERM'],
    ['kill', 99, 'SIGKILL'],
  ]);
});

it('is out of sight in the table, and ends with its process once', () => {
  const manager = new ProcessManager();
  const ended: string[] = [];
  const process = manager.spawn('node main.js', () => new Promise(() => {}));
  const leave = manager.hostThread({
    pid: process.pid,
    ppid: 1,
    cwd: '/',
    context: { callerPid: process.pid, detached: new AbortController().signal },
    end() {
      ended.push('thread');
      leave();
    },
    route: { emit: () => false },
  });
  expect(manager.snapshot().map(({ pid }) => pid)).toEqual([1, process.pid]);
  process.kill('SIGKILL');
  expect(ended).toEqual(['thread']);
});
