import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import {
  type NpmInstallCall,
  type NpmProgramInstall,
  createNpmInstalls,
  installInOwner,
} from './npm-install-route.ts';

const request = { args: ['install', 'ms'], cwd: '/project/made', env: { A: '1' } };

function guest() {
  const written: [string, string][] = [];
  const out = (name: string) => ({ write: (text: string) => void written.push([name, text]) });
  const kill = vi.fn();
  const proc = Object.assign(new EventEmitter(), {
    pid: 7,
    kill,
    stdout: out('stdout'),
    stderr: out('stderr'),
  });
  return { proc: proc as unknown as NodeJS.Process, signals: proc, written, kill };
}

/** An install that runs until its signal; what it was told on the way. */
function endless() {
  const stopped: string[] = [];
  let unwound = 0;
  const install: NpmProgramInstall = (_request, _write, signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        stopped.push((signal.reason as Error).message);
        setTimeout(() => {
          unwound++;
          reject(signal.reason);
        }, 5);
      });
    });
  return { install, stopped, unwound: () => unwound };
}

describe('npm install from a program', () => {
  it('prints in order while the install goes and ends with its exit code', async () => {
    let finish = (_exit: number) => {};
    const seen: unknown[] = [];
    const installs = createNpmInstalls((asked, write) => {
      seen.push({ args: asked.args, cwd: asked.cwd, env: asked.env });
      write(1, 'one ');
      write(2, 'two ');
      write(1, 'three');
      return new Promise((resolve) => {
        finish = (exit) => {
          write(1, 'last');
          resolve(exit);
        };
      });
    });
    const { proc, written, signals } = guest();
    const exit = installInOwner(request, proc, (message) => installs.handle(message));
    await vi.waitFor(() => expect(written).toHaveLength(3));
    expect(written).toEqual([
      ['stdout', 'one '],
      ['stderr', 'two '],
      ['stdout', 'three'],
    ]);
    finish(3);
    expect(await exit).toBe(3);
    expect(written.at(-1)).toEqual(['stdout', 'last']);
    expect(seen).toEqual([request]);
    expect(signals.listenerCount('SIGINT') + signals.listenerCount('SIGTERM')).toBe(0);
  });

  it('a rejected install is exit 1 with its message', async () => {
    const installs = createNpmInstalls(() => Promise.reject(new Error('no registry')));
    const { proc, written } = guest();
    expect(await installInOwner(request, proc, (message) => installs.handle(message))).toBe(1);
    expect(written).toEqual([['stderr', 'npm: no registry\n']]);
  });

  it('at loglevel silent only what npm would not have failed at is said', async () => {
    const native = Object.assign(new Error('native'), { code: 'ENATIVEUNSUPPORTED' });
    for (const [error, said] of [
      [new Error('404'), []],
      [native, [['stderr', 'npm: native\n']]],
    ] as const) {
      const installs = createNpmInstalls(() => Promise.reject(error));
      const { proc, written } = guest();
      const env = { npm_config_loglevel: 'silent' };
      const exit = installInOwner({ ...request, env }, proc, (call) => installs.handle(call));
      expect(await exit).toBe(1);
      expect(written).toEqual(said);
    }
  });

  it.each(['SIGINT', 'SIGTERM'])(
    '%s stops the install and ends the process by it',
    async (name) => {
      const run = endless();
      const installs = createNpmInstalls(run.install);
      const { proc, signals, kill, written } = guest();
      const exit = installInOwner(request, proc, (message) => installs.handle(message));
      signals.emit(name, name);
      expect(run.stopped).toEqual(['npm was stopped']);
      // A second one is not caught: it ends the process at once.
      expect(signals.listenerCount(name)).toBe(0);
      // The first waits until the install has put things back.
      expect(kill).not.toHaveBeenCalled();
      await exit;
      expect(run.unwound()).toBe(1);
      expect(kill).toHaveBeenCalledWith(7, name);
      expect(written).toEqual([]);
    },
  );

  it('a signal its scripts outlast does not stop it: its output and exit code are npm’s', async () => {
    let finish = (_exit: number) => {};
    let stopped = false;
    const caught: unknown[] = [];
    const installs = createNpmInstalls(
      (_request, write, signal) => {
        signal.addEventListener('abort', () => {
          stopped = true;
        });
        return new Promise((resolve) => {
          finish = (exit) => {
            write(2, 'report');
            resolve(exit);
          };
        });
      },
      (pid, signal) => caught.push([pid, signal]) > 0,
    );
    const { proc, signals, kill, written } = guest();
    const gone = new AbortController();
    const caller = { callerPid: 7, detached: gone.signal };
    const exit = installInOwner(request, proc, (message) => installs.handle(message, caller));
    signals.emit('SIGTERM', 'SIGTERM');
    expect(caught).toEqual([[7, 'SIGTERM']]);
    expect(stopped).toBe(false);
    expect(signals.listenerCount('SIGTERM')).toBe(0);
    finish(1);
    expect(await exit).toBe(1);
    expect(written).toEqual([['stderr', 'report']]);
    expect(kill).not.toHaveBeenCalled();
  });

  it.each(['the end of its npm', 'the close of the project'])(
    '%s stops an install that has caught a signal',
    async (what) => {
      const run = endless();
      const installs = createNpmInstalls(run.install, () => true);
      const gone = new AbortController();
      const caller = { callerPid: 7, detached: gone.signal };
      const { id } = installs.handle({ op: 'start', ...request }, caller) as { id: number };
      expect(installs.handle({ op: 'stop', id, signal: 'SIGTERM' }, caller)).toBe(true);
      expect(run.stopped).toEqual([]);
      if (what === 'the end of its npm') gone.abort();
      else void installs.close();
      expect(run.stopped).toHaveLength(1);
      await installs.close();
      expect(run.unwound()).toBe(1);
    },
  );

  it('the end of the caller stops only its install', () => {
    const [mine, other] = [endless(), endless()];
    const installs = createNpmInstalls((asked, write, signal) =>
      (asked.cwd === '/mine' ? mine : other).install(asked, write, signal),
    );
    const gone = new AbortController();
    const start = { op: 'start', ...request } as const;
    installs.handle({ ...start, cwd: '/mine' }, { callerPid: 5, detached: gone.signal });
    installs.handle({ ...start, cwd: '/other' }, { callerPid: 6 });
    gone.abort();
    expect([mine.stopped, other.stopped]).toEqual([['npm was stopped'], []]);
  });

  it('close waits until every install has unwound, a stopped one too', async () => {
    const run = endless();
    const installs = createNpmInstalls(run.install);
    const start: Parameters<NpmInstallCall>[0] = { op: 'start', ...request };
    const { id } = installs.handle(start) as { id: number };
    installs.handle(start);
    installs.handle({ op: 'drop', id });
    await installs.close();
    expect(run.stopped).toEqual(['npm was stopped', 'the project is closed']);
    expect(run.unwound()).toBe(2);
    expect(() => installs.handle({ op: 'next', id })).toThrow('no such install');
  });
});
