/** ADR-0749: a child killed by a signal is a zombie until its living parent program hears it. */
import { describe, expect, it } from 'vitest';
import { type ProcessIO, ProcessManager } from '../src/process-manager.ts';
import { REAP_AFTER_MS } from '../src/process-reap.ts';

function untilKilled(io: ProcessIO): Promise<void> {
  return new Promise((resolve) =>
    io.signal.addEventListener('abort', () => resolve(), { once: true }),
  );
}

/** A program that ends when told. */
function ending(): { run: (io: ProcessIO) => Promise<void>; end: () => void } {
  let done = (): void => {};
  const run = () =>
    new Promise<void>((resolve) => {
      done = resolve;
    });
  return { run, end: () => done() };
}

const pids = (manager: ProcessManager) => manager.snapshot().map(({ pid }) => pid);

describe('a zombie (ADR-0749)', () => {
  it('answers kill until reaped, is out of the listings, and is heard REAP_AFTER_MS after the death', async () => {
    const manager = new ProcessManager();
    const parent = manager.spawn('node', untilKilled);
    const child = manager.spawn('node', untilKilled, parent.pid);
    const said: string[] = [];
    child.on('exit', (code, signal) => said.push(`exit ${String(code)} ${String(signal)}`));
    expect(manager.signal(child.pid, 'SIGTERM')).toBe('ok');
    // Host timers fire by due time, then start; a later start can count from a clock 1 ms on.
    for (const ms of [REAP_AFTER_MS - 2, REAP_AFTER_MS, REAP_AFTER_MS + 2]) {
      setTimeout(() => said.push(`timer ${String(ms)}`), ms);
    }
    expect([child.signalCode, manager.signal(child.pid, null)]).toEqual([null, 'ok']);
    expect(manager.signal(child.pid, 'SIGINT')).toBe('ok');
    expect(pids(manager)).toEqual([1, parent.pid]);
    expect(manager.list()).toEqual([parent]);
    await new Promise((resolve) => setTimeout(resolve, REAP_AFTER_MS + 8));
    expect(said).toEqual(['timer 1', 'exit null SIGTERM', 'timer 3', 'timer 5']);
    expect(manager.signal(child.pid, null)).toBe('ESRCH');
    parent.kill();
  });

  it("is reaped at once by the host's kill, an ancestor's end, its parent's own end", async () => {
    const manager = new ProcessManager();
    const exits: string[] = [];
    const watch = (handle: ReturnType<ProcessManager['spawn']>, name: string) =>
      handle.on('exit', (_code, signal) => exits.push(`${name} ${String(signal)}`));

    const parent = manager.spawn('node', untilKilled);
    const byHost = manager.spawn('node', untilKilled, parent.pid);
    watch(byHost, 'host');
    manager.signal(byHost.pid, 'SIGTERM');
    expect(manager.kill(byHost.pid)).toBe(true);
    expect(exits).toEqual(['host SIGTERM']);

    const middle = manager.spawn('node', untilKilled, parent.pid);
    const below = manager.spawn('node', untilKilled, middle.pid);
    watch(below, 'below');
    manager.signal(below.pid, 'SIGTERM');
    parent.kill('SIGKILL');
    expect(exits).toEqual(['host SIGTERM', 'below SIGTERM']);

    const program = ending();
    const owner = manager.spawn('node', program.run);
    const orphan = manager.spawn('node', untilKilled, owner.pid);
    watch(orphan, 'orphan');
    await Promise.resolve(); // Its program runs.
    manager.signal(orphan.pid, 'SIGTERM');
    program.end();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(exits).toEqual(['host SIGTERM', 'below SIGTERM', 'orphan SIGTERM']);
    // A reap done early leaves no timer to hear it twice.
    await new Promise((resolve) => setTimeout(resolve, REAP_AFTER_MS + 5));
    expect(exits).toHaveLength(3);
  });

  it("a sibling's own end is heard after the zombies; a zombie's reap hears the others in spawn order", async () => {
    const manager = new ProcessManager();
    const parent = manager.spawn('node', untilKilled);
    const said: string[] = [];
    const helper = ending();
    const first = manager.spawn('node', untilKilled, parent.pid);
    const ends = manager.spawn('node', helper.run, parent.pid);
    const second = manager.spawn('node', untilKilled, parent.pid);
    for (const [handle, name] of [
      [first, 'first'],
      [ends, 'ends'],
      [second, 'second'],
    ] as const) {
      handle.on('exit', () => said.push(name));
    }
    await Promise.resolve(); // Its program runs.
    manager.signal(second.pid, 'SIGTERM');
    manager.signal(first.pid, 'SIGTERM');
    helper.end();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(said).toEqual(['first', 'second', 'ends']);

    const a = manager.spawn('node', untilKilled, parent.pid);
    const b = manager.spawn('node', untilKilled, parent.pid);
    a.on('exit', () => said.push('a'));
    b.on('exit', () => said.push('b'));
    manager.signal(b.pid, 'SIGTERM');
    manager.signal(a.pid, 'SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, REAP_AFTER_MS + 5));
    expect(said.slice(3)).toEqual(['a', 'b']);
    parent.kill();
  });

  it("the host's own child (pid 1 parent) is heard at once, as before", () => {
    const manager = new ProcessManager();
    const child = manager.spawn('node', untilKilled);
    manager.signal(child.pid, 'SIGTERM');
    expect([child.signalCode, manager.signal(child.pid, null)]).toEqual(['SIGTERM', 'ESRCH']);
  });
});
