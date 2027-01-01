/** ADR-0749: a child killed by a signal is a zombie until its parent, a Node program with a loop, hears it. */
import {
  type ProcessHandle,
  type ProcessIO,
  globalProcessManager as manager,
} from '@riftydev/kernel';
import { REAP_AFTER_MS } from '@riftydev/kernel/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import './index.ts';
import { NodeProcess } from './process.ts';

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

/** A record run by a Node process of this realm: it hears its children's deaths later. */
function program(run: (io: ProcessIO) => Promise<void> = untilKilled): ProcessHandle {
  const handle = manager.spawn('node', run);
  Object.assign(new NodeProcess(), { pid: handle.pid });
  return handle;
}

const pids = () => manager.snapshot().map(({ pid }) => pid);
const exited = (handle: ProcessHandle) => new Promise((resolve) => handle.once('exit', resolve));

afterEach(() => {
  for (const handle of manager.list()) handle.kill('SIGKILL');
});

describe('a zombie (ADR-0749)', () => {
  it('answers kill until reaped, is out of the listings, and is heard about REAP_AFTER_MS after the death', async () => {
    const parent = program();
    const child = manager.spawn('node', untilKilled, parent.pid);
    const said: string[] = [];
    child.on('exit', (code: unknown, signal: unknown) => said.push(`exit ${code} ${signal}`));
    expect(manager.signal(child.pid, 'SIGTERM')).toBe('ok');
    // Host timers fire by due time, then start; a later start can count from a clock 1 ms on.
    for (const ms of [REAP_AFTER_MS - 2, REAP_AFTER_MS + 2]) {
      setTimeout(() => said.push(`timer ${String(ms)}`), ms);
    }
    expect([child.signalCode, manager.signal(child.pid, null)]).toEqual([null, 'ok']);
    expect(manager.signal(child.pid, 'SIGINT')).toBe('ok');
    expect(pids()).not.toContain(child.pid);
    expect(manager.list()).not.toContain(child);
    await vi.waitFor(() => expect(said).toHaveLength(3));
    expect(said).toEqual(['timer 1', 'exit null SIGTERM', 'timer 5']);
    expect(manager.signal(child.pid, null)).toBe('ESRCH');
  });

  it("is reaped at once by the host's kill, an ancestor's end, its parent's own end", async () => {
    const exits: string[] = [];
    const watch = (handle: ProcessHandle, name: string) =>
      handle.on('exit', (_code: unknown, signal: unknown) => exits.push(`${name} ${signal}`));

    const parent = program();
    const byHost = manager.spawn('node', untilKilled, parent.pid);
    watch(byHost, 'host');
    manager.signal(byHost.pid, 'SIGTERM');
    expect(manager.kill(byHost.pid)).toBe(true);
    expect(exits).toEqual(['host SIGTERM']);

    const middle = manager.spawn('node', untilKilled, parent.pid);
    Object.assign(new NodeProcess(), { pid: middle.pid });
    const below = manager.spawn('node', untilKilled, middle.pid);
    watch(below, 'below');
    manager.signal(below.pid, 'SIGTERM');
    parent.kill('SIGKILL');
    expect(exits).toEqual(['host SIGTERM', 'below SIGTERM']);

    const code = ending();
    const owner = program(code.run);
    const orphan = manager.spawn('node', untilKilled, owner.pid);
    watch(orphan, 'orphan');
    await Promise.resolve(); // Its program runs.
    manager.signal(orphan.pid, 'SIGTERM');
    code.end();
    await vi.waitFor(() => expect(exits).toHaveLength(3));
    expect(exits).toEqual(['host SIGTERM', 'below SIGTERM', 'orphan SIGTERM']);
    // A reap done early leaves no timer to hear it twice: a later zombie's reap comes after theirs.
    const sentinel = manager.spawn('node', untilKilled, program().pid);
    manager.signal(sentinel.pid, 'SIGTERM');
    await exited(sentinel);
    expect(exits).toHaveLength(3);
  });

  it("a sibling's own end is heard after the zombies; a zombie's reap hears the others in spawn order", async () => {
    const parent = program();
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
    await vi.waitFor(() => expect(said).toHaveLength(3));
    expect(said).toEqual(['first', 'second', 'ends']);

    const a = manager.spawn('node', untilKilled, parent.pid);
    const b = manager.spawn('node', untilKilled, parent.pid);
    a.on('exit', () => said.push('a'));
    b.on('exit', () => said.push('b'));
    manager.signal(b.pid, 'SIGTERM');
    manager.signal(a.pid, 'SIGTERM');
    await Promise.all([exited(a), exited(b)]);
    expect(said.slice(3)).toEqual(['a', 'b']);
  });

  it("a host's glue (a table record no Node process runs) hears at once, as on main", () => {
    const glue = manager.spawn('npm', untilKilled);
    const script = manager.spawn('node', untilKilled, glue.pid);
    manager.signal(script.pid, 'SIGTERM');
    expect([script.signalCode, manager.signal(script.pid, null)]).toEqual(['SIGTERM', 'ESRCH']);
  });
});
