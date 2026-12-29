/**
 * A `worker_threads` thread without isolation: the Worker realm a no-COI child process has, started
 * and ended by the owner (ADR-0673), under its creator's pid and out of sight in its process table.
 */
import { NotImplementedError, ownTarget, primordials } from '@riftydev/io';
import { runTurn } from '@riftydev/io/internal';
import { globalProcessManager } from '@riftydev/kernel';
import { createChildOutput } from '@riftydev/kernel/internal';
import { activeChildProcessContext } from '../builtins/child_process-worker.ts';
import { readNodeProcessTerminal } from '../builtins/process-lifecycle-events.ts';
import { type StartThreadRealm, threadProcess } from '../builtins/worker_threads-realm.ts';
import { hostSetTimeout } from '../internal/node-ipc-inbox.ts';
import { hasNoCoiChildTransport } from './no-coi-child-transport.ts';
import { openNoCoiRealm } from './no-coi-realm.ts';

/** Threads whose creator has not been told of their end: how to end each, its creator's program being over. */
const live = new Set<() => void>();

/** The program of this realm is over: its threads end before this returns, and tell nothing more. */
export function endNoCoiThreads(): void {
  for (const over of [...live]) over();
}

/** Compiled code runs on after its program ended (`KernelThread.post`): the next call of its glue throws too. */
function assertProgramRuns(): void {
  const terminal = readNodeProcessTerminal();
  if (terminal !== null) throw terminal;
}

/** At `new Worker`, before anything of it exists. */
export function assertNoCoiThreads(): void {
  assertProgramRuns();
  if (hasNoCoiChildTransport()) return;
  throw new NotImplementedError(
    'worker_threads.Worker',
    'without cross-origin isolation a thread requires a rifty Service Worker that intercepts its Worker',
  );
}

export const startNoCoiThread: StartThreadRealm = (launch, program, events) => {
  const { pid, ppid, cwd } = threadProcess(program.process);
  const realm = openNoCoiRealm(activeChildProcessContext().federated);
  // Its own children are this process's.
  const { context, control } = realm;
  context.callerPid = pid;
  const stdout = createChildOutput();
  const stderr = createChildOutput();
  let running = true;
  /** Ended at the owner: nothing it posted since reaches this realm. */
  const end = (): void => {
    if (!running) return;
    running = false;
    ownTarget(control).onmessage = null;
    try {
      leave();
    } finally {
      realm.end();
    }
  };
  /** Once, whatever comes first: its own end, a `terminate()` that is told a turn later, the program's end. */
  const tell = (word: () => void): void => {
    if (live.delete(over)) word();
  };
  /** A turn of the loop: the ticks its listeners queue run before their promise jobs, as Node's. */
  const exited = (code: number): void => tell(() => runTurn(() => events.exit(code)));
  const over = (): void => {
    try {
      end();
    } finally {
      tell(() => events.over());
    }
  };
  const leave = globalProcessManager.hostThread({
    pid,
    ppid,
    cwd,
    context,
    end: over,
    route: {
      emit: () => false,
      controlKill(child, signal) {
        control.postMessage({ kind: 'control:kill-tree', pid: child, signal });
        return true;
      },
      controlSignal(child, signal) {
        control.postMessage({ kind: 'control:signal', signal, pid: child });
        return true;
      },
    },
  });
  live.add(over);
  ownTarget(control).onmessage = ({ data: frame }: MessageEvent) => {
    if (frame?.kind === 'stdout' || frame?.kind === 'stderr')
      (frame.kind === 'stdout' ? stdout : stderr).push(frame.bytes);
    else if (frame?.kind === 'ipc:message') events.message(frame.payload);
    else if (frame?.kind === 'ipc:error') events.error(frame.payload);
    else if (frame?.kind === 'control:self-exit') {
      end();
      exited(frame.code);
    }
  };
  try {
    realm.start(
      {
        pid,
        ppid,
        argv: program.argv,
        cwd,
        env: program.env,
        ipc: 'none',
        execArgv: launch.execArgv ?? [],
        terminal: undefined,
        thread: launch,
      },
      program.transfer,
      (message) => {
        end();
        tell(() => events.peerError(new primordials.Error(message)));
      },
    );
  } catch (error) {
    live.delete(over);
    end();
    throw error;
  }
  return {
    stdout,
    stderr,
    send(payload, transfer = []) {
      assertProgramRuns();
      if (!running) return false;
      control.postMessage({ kind: 'ipc:message', payload }, [...transfer]);
      return true;
    },
    // Node's order: the thread is gone in the call, 'exit' 1 comes on a later turn of the loop.
    kill() {
      if (!running) return;
      end();
      hostSetTimeout(exited, 0, 1);
    },
  };
};
