/** ADR-0749: a child killed by a signal is a zombie until its parent, a Node program with a loop, hears it. */
import { readFileSync, readdirSync } from 'node:fs';
import {
  type ProcessHandle,
  type ProcessIO,
  globalProcessManager as manager,
} from '@riftydev/kernel';
import {
  REAP_AFTER_MS,
  REAP_AFTER_TURNS,
  heardByLoop,
  reapChildren,
} from '@riftydev/kernel/internal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import './index.ts';
import { withChildParent } from './child_process-worker.ts';
import { spawn } from './child_process.ts';
import { riftyProcess } from './process.ts';
import { queueIoCompletion, queueRequestTurn, setImmediate } from './timers.ts';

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

/** Its parent is a program whose loop runs, as `ChildProcess` marks its own. */
function markOwn(handle: ProcessHandle): void {
  heardByLoop(handle, {
    ended: () => false,
    deliver: (hear) => queueIoCompletion(hear),
    turn: (then) => void queueRequestTurn(then).unref(),
  });
}

function childOf(
  parent: ProcessHandle,
  run: (io: ProcessIO) => Promise<void> = untilKilled,
): ProcessHandle {
  const handle = manager.spawn('node', run, parent.pid);
  markOwn(handle);
  return handle;
}

const pids = () => manager.snapshot().map(({ pid }) => pid);
const exited = (handle: ProcessHandle) => new Promise((resolve) => handle.once('exit', resolve));

afterEach(() => {
  for (const handle of manager.list()) handle.kill('SIGKILL');
});

describe('a zombie (ADR-0749)', () => {
  it('answers kill until reaped, is out of the listings, and is heard about REAP_AFTER_MS after the death', async () => {
    const parent = manager.spawn('node', untilKilled);
    const child = childOf(parent);
    const said: string[] = [];
    child.on('exit', (code: unknown, signal: unknown) => said.push(`exit ${code} ${signal}`));
    expect(manager.signal(child.pid, 'SIGTERM')).toBe('ok');
    // Host timers fire by due time, then start; a later start can count from a clock 1 ms on.
    setTimeout(() => said.push('timer'), REAP_AFTER_MS - 2);
    expect([child.signalCode, manager.signal(child.pid, null)]).toEqual([null, 'ok']);
    expect(manager.signal(child.pid, 'SIGINT')).toBe('ok');
    expect(pids()).not.toContain(child.pid);
    expect(manager.list()).not.toContain(child);
    await exited(child);
    expect(said).toEqual(['timer', 'exit null SIGTERM']);
    expect(manager.signal(child.pid, null)).toBe('ESRCH');
  });

  it("is reaped at once by the host's kill, an ancestor's end, its parent's own end", async () => {
    const exits: string[] = [];
    const watch = (handle: ProcessHandle, name: string) =>
      handle.on('exit', (_code: unknown, signal: unknown) => exits.push(`${name} ${signal}`));

    const parent = manager.spawn('node', untilKilled);
    const byHost = childOf(parent);
    watch(byHost, 'host');
    manager.signal(byHost.pid, 'SIGTERM');
    expect(manager.kill(byHost.pid)).toBe(true);
    expect(exits).toEqual(['host SIGTERM']);

    const middle = childOf(parent);
    const below = childOf(middle);
    watch(below, 'below');
    manager.signal(below.pid, 'SIGTERM');
    parent.kill('SIGKILL');
    expect(exits).toEqual(['host SIGTERM', 'below SIGTERM']);

    const code = ending();
    const owner = manager.spawn('node', code.run);
    const orphan = childOf(owner);
    watch(orphan, 'orphan');
    await Promise.resolve(); // Its program runs.
    manager.signal(orphan.pid, 'SIGTERM');
    code.end();
    await vi.waitFor(() => expect(exits).toHaveLength(3));
    expect(exits).toEqual(['host SIGTERM', 'below SIGTERM', 'orphan SIGTERM']);
    // A reap done early leaves no timer to hear it twice: a later zombie's reap comes after theirs.
    const sentinel = childOf(manager.spawn('node', untilKilled));
    manager.signal(sentinel.pid, 'SIGTERM');
    await exited(sentinel);
    expect(exits).toHaveLength(3);
  });

  it('each is heard REAP_AFTER_MS after its own death, no sibling brings it forward; an end of its own comes behind the dead', async () => {
    const parent = manager.spawn('node', untilKilled);
    const said: string[] = [];
    const age = new Map<string, number>();
    const helper = ending();
    const ends = childOf(parent, helper.run);
    const [first, second] = [childOf(parent), childOf(parent)];
    const died = new Map<string, number>();
    for (const [handle, name] of [
      [first, 'first'],
      [ends, 'ends'],
      [second, 'second'],
    ] as const) {
      handle.on('exit', () => {
        said.push(name);
        age.set(name, performance.now() - (died.get(name) ?? 0));
        // Each is an event of its own: its jobs run before the next one's.
        queueMicrotask(() => said.push(`${name} job`));
      });
    }
    await Promise.resolve(); // Its program runs.
    const kill = (handle: ProcessHandle, name: string) => {
      died.set(name, performance.now());
      manager.signal(handle.pid, 'SIGTERM');
    };
    kill(second, 'second');
    helper.end();
    for (let job = 0; job < 5; job++) await null; // It has ended.
    while (performance.now() - (died.get('second') ?? 0) < REAP_AFTER_MS - 1);
    kill(first, 'first');
    await vi.waitFor(() => expect(said).toHaveLength(6));
    expect(said).toEqual(['second', 'second job', 'ends', 'ends job', 'first', 'first job']);
    // A host timer may count from a clock up to 1 ms behind.
    for (const name of ['first', 'second'])
      expect(age.get(name)).toBeGreaterThanOrEqual(REAP_AFTER_MS - 1);
  });

  it('is not heard before REAP_AFTER_TURNS turns of the loop, however long each took; no gated chain is longer', async () => {
    const child = childOf(manager.spawn('node', untilKilled));
    let turns = 0;
    const heard = new Promise<number>((resolve) => child.on('exit', () => resolve(turns)));
    manager.signal(child.pid, 'SIGTERM');
    const turn = (): void => {
      turns++;
      const from = performance.now();
      while (performance.now() - from < REAP_AFTER_MS + 1);
      if (turns < 20) setImmediate(turn);
    };
    setImmediate(turn);
    const longest = REAP_AFTER_TURNS - 1;
    expect(await heard).toBeGreaterThanOrEqual(longest);

    // Node's majority has the `'exit'` behind each chain of the gate: a longer one needs a larger floor.
    const cases = new URL(
      '../../../../tools/node-parity-runner/cases/child_process/',
      import.meta.url,
    );
    const chains = readdirSync(cases)
      .filter((name) => name.startsWith('child-death-'))
      .flatMap((name) => [
        ...readFileSync(new URL(name, cases), 'utf8').matchAll(/\bimm(?:\(|, )(\d+)\)/g),
      ])
      .map(([, length]) => Number(length));
    expect(Math.max(...chains)).toBe(longest);
  });

  it('a `sh` killed while its child lives is heard behind a sibling killed before it, once', async () => {
    const parent = manager.spawn('node', untilKilled);
    const said: string[] = [];
    const first = childOf(parent);
    const reading = ending(); // It reads its child's output to the end.
    const shell = manager.spawn('sh', reading.run, parent.pid, { childrenOutlive: true });
    markOwn(shell);
    const below = manager.spawn('node', untilKilled, shell.pid);
    await Promise.resolve(); // Its program runs.
    first.on('exit', () => said.push('first'));
    shell.on('exit', (_code: unknown, signal: unknown) => said.push(`sh ${signal}`));
    manager.signal(first.pid, 'SIGTERM');
    manager.signal(shell.pid, 'SIGTERM');
    expect([said, manager.signal(shell.pid, null)]).toEqual([[], 'ok']);
    await exited(shell);
    expect(manager.signal(below.pid, null)).toBe('ok');
    const closed = new Promise((resolve) => shell.once('close', resolve));
    manager.signal(below.pid, 'SIGTERM');
    reading.end();
    await closed;
    expect(said).toEqual(['first', 'sh SIGTERM']);
  });

  it('prints nothing after its death, if its code had not started or goes on', async () => {
    const parent = manager.spawn('node', untilKilled);
    const printed: string[] = [];
    const child = childOf(parent, async (io) => {
      io.write('stdout', 'started');
      await new Promise((resolve) => setImmediate(resolve));
      io.write('stdout', 'went on');
    });
    child.on('stdout', (chunk: unknown) => printed.push(String(chunk)));
    manager.signal(child.pid, 'SIGTERM');
    await exited(child);
    expect(printed).toEqual([]);
  });

  it('goes with a parent that has no record to end, and what waits behind it', async () => {
    const parent = manager.spawn('node', untilKilled);
    const said: string[] = [];
    const helper = ending();
    const killed = childOf(parent);
    const ends = childOf(parent, helper.run);
    killed.on('exit', () => said.push('killed'));
    ends.on('exit', () => said.push('ends'));
    await Promise.resolve();
    manager.signal(killed.pid, 'SIGTERM');
    helper.end();
    await Promise.resolve();
    await Promise.resolve();
    expect([said, manager.signal(ends.pid, null)]).toEqual([[], 'ok']);
    reapChildren(parent.pid);
    expect(said).toEqual(['killed', 'ends']);
    expect(manager.signal(killed.pid, null)).toBe('ESRCH');
  });

  it('a child dies with its living parent at once, and under one that exits: no one is left to hear it later', () => {
    const parent = manager.spawn('node', untilKilled);
    const child = childOf(parent);
    parent.kill('SIGKILL');
    expect([child.signalCode, manager.signal(child.pid, null)]).toEqual(['SIGKILL', 'ESRCH']);

    const late = manager.spawn('node', untilKilled, manager.spawn('node', untilKilled).pid);
    heardByLoop(late, {
      ended: () => true,
      deliver: () => () => {},
      turn: () => {},
    });
    manager.signal(late.pid, 'SIGTERM');
    expect(manager.signal(late.pid, null)).toBe('ESRCH');
  });

  it("`ChildProcess`: a program's own child is heard later, one started for a host's glue at once", async () => {
    const own = spawn('ps', []);
    const glue = manager.spawn('sh', untilKilled);
    const below = withChildParent(glue.pid, () => spawn('ps', []));
    for (const { pid } of [own, below]) manager.signal(pid, 'SIGTERM');
    expect([own, below].map(({ pid }) => manager.signal(pid, null))).toEqual(['ok', 'ESRCH']);
    await Promise.all([own, below].map((child) => new Promise((end) => child.on('close', end))));
  });

  it("a host's glue hears at once, as on main: npm, and pid 1, the pid of this realm's own process too", () => {
    for (const ppid of [manager.spawn('npm', untilKilled).pid, riftyProcess.pid]) {
      const job = manager.spawn('node', untilKilled, ppid);
      manager.signal(job.pid, 'SIGTERM');
      expect([job.signalCode, manager.signal(job.pid, null)]).toEqual(['SIGTERM', 'ESRCH']);
    }
  });
});
