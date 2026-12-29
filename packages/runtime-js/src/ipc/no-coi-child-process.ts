import {
  EventEmitter,
  NotImplementedError,
  type Readable,
  type Writable,
  ownTarget,
  retireEventEmitterListeners,
} from '@riftydev/io';
import { type ProcessHandle, globalProcessManager } from '@riftydev/kernel';
import { bindPortAsWritable, createChildOutput, signalBit } from '@riftydev/kernel/internal';
import {
  type SpawnWorkerChildOptions,
  activeChildProcessContext,
  snapshotChildEnvironment,
} from '../builtins/child_process-worker.ts';
import { nodeChildSpawnOptions } from '../builtins/node-entry-runtime-config.ts';
import { NODE_PROCESS_IDENTITY } from '../builtins/process-identity.ts';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import { type NoCoiRealm, openNoCoiRealm } from './no-coi-realm.ts';

/** The realm's own: a child outlives what its parent's program puts on the global. */
const HostPromise = globalThis.Promise;

export function spawnNoCoiChild(
  command: string,
  args: readonly string[],
  options: SpawnWorkerChildOptions,
):
  | NotImplementedError
  | {
      handle: ProcessHandle;
      stdin: Writable;
      stdout: Readable;
      stderr: Readable;
      inbound: EventEmitter;
    } {
  const parent = activeChildProcessContext();
  const evaluation = options.eval;
  const plan = buildChildExecutionPlan(
    parent.cwd,
    options.cwd,
    evaluation === undefined ? args[0] : undefined,
  );
  if (evaluation === undefined && plan.entryPath === undefined) {
    throw new Error('child entry path is missing');
  }
  const argv =
    evaluation === undefined || plan.entryPath !== undefined
      ? [NODE_PROCESS_IDENTITY.execPath, plan.entryPath as string, ...args.slice(1)]
      : [NODE_PROCESS_IDENTITY.execPath, ...args];
  const env = snapshotChildEnvironment(options.env, parent.env);
  let realm: NoCoiRealm;
  try {
    realm = openNoCoiRealm(parent.federated);
  } catch (error) {
    if (
      error instanceof NotImplementedError &&
      error.feature === 'child_process.spawn.service-worker'
    )
      return error;
    throw error;
  }
  const { control } = realm;
  const inbound = new EventEmitter();
  const endRealm = (): void => {
    retireEventEmitterListeners(inbound);
    realm.end();
  };
  // The port buffers startup messages; the returned child must already be able to send.
  inbound.on('send', (payload) => control.postMessage({ kind: 'ipc:message', payload }));
  inbound.on('disconnect-request', () => control.postMessage({ kind: 'ipc:disconnect' }));
  const stdout = createChildOutput();
  const stderr = createChildOutput();
  const stdin = bindPortAsWritable(realm.stdin);
  let failed: (message: string) => void = () => {};
  const handle: ProcessHandle = (() => {
    try {
      return globalProcessManager.spawn(
        command,
        async (io) => {
          if (io.signal.aborted) {
            endRealm();
            return;
          }
          let caughtSignals = 0;
          io.onSignal((signal) => {
            if (!(caughtSignals & signalBit(signal))) return false;
            control.postMessage({ kind: 'control:signal', signal });
            return true;
          });
          await new HostPromise<void>((resolve) => {
            let settled = false;
            /** Its Worker is ended at the owner before its parent hears of its end (ADR-0673). */
            const end = (): void => {
              settled = true;
              try {
                endRealm();
              } finally {
                io.signal.removeEventListener('abort', cleanup);
                resolve();
              }
            };
            const cleanup = (): void => {
              if (!settled) end();
            };
            const finish = (code: number): void => {
              if (settled) return;
              try {
                end();
              } finally {
                io.complete(code);
              }
            };
            io.signal.addEventListener('abort', cleanup, { once: true });
            if (io.signal.aborted) {
              cleanup();
              return;
            }
            ownTarget(control).onmessage = (event: MessageEvent) => {
              if (settled) return;
              const frame = event.data;
              if (frame?.kind === 'stdout' || frame?.kind === 'stderr') {
                (frame.kind === 'stdout' ? stdout : stderr).push(frame.bytes);
              } else if (frame?.kind === 'control:self-exit') {
                finish(frame.code);
              } else if (frame?.kind === 'control:caught-signals') {
                caughtSignals = frame.mask;
              } else if (frame?.kind === 'control:self-signal') {
                handle.kill(frame.signal);
              } else if (frame?.kind === 'ipc:message') {
                handle.emit('message', frame.payload);
              } else if (frame?.kind === 'ipc:disconnect') {
                handle.emit('disconnect');
              }
            };
            failed = (message) => {
              if (settled) return;
              stderr.push(`${message}\n`);
              finish(1);
            };
          });
        },
        parent.pid,
        {
          ...nodeChildSpawnOptions(plan.cwd, parent.federated),
          remoteControl: {
            context: realm.context,
            kill(pid, signal) {
              control.postMessage({ kind: 'control:kill-tree', pid, signal });
              return true;
            },
            signal(pid, signal) {
              control.postMessage({ kind: 'control:signal', signal, pid });
              return true;
            },
          },
        },
      );
    } catch (error) {
      endRealm();
      throw error;
    }
  })();
  realm.context.callerPid = handle.pid;
  handle.on('stderr', (chunk) => stderr.push(chunk));
  // In this call: the parent may wait next for what this child does (`execSync` of its client). What it
  // tells comes on a later task, the handler above listens by then.
  try {
    realm.start(
      {
        pid: handle.pid,
        ppid: parent.pid,
        argv,
        cwd: plan.cwd,
        env,
        ipc: options.ipc,
        execArgv: options.execArgv ?? [],
        terminal: options.terminal,
        ...(evaluation === undefined ? {} : { eval: evaluation }),
      },
      [],
      (message) => failed(message),
    );
  } catch (error) {
    handle.kill('SIGKILL');
    throw error;
  }
  return { handle, stdin, stdout, stderr, inbound };
}
