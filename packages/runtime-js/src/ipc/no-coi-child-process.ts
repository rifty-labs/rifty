import {
  EventEmitter,
  NotImplementedError,
  type Readable,
  type Writable,
  inheritedPageMemory,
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
import { selectedVmEngineName } from '../builtins/vm/engine-name.ts';
import { buildChildExecutionPlan } from '../internal/node-entry-path.ts';
import { noCoiChildHost } from './no-coi-child-host.ts';
import { openNoCoiChildRoute } from './no-coi-child-transport.ts';

// Before a program's ports are counted (ADR-0447): these are rifty's.
const HostChannel = globalThis.MessageChannel;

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
  const env = snapshotChildEnvironment(options.env, parent.env, true);
  const vmEngine = selectedVmEngineName();
  let route: ReturnType<typeof openNoCoiChildRoute>;
  try {
    route = openNoCoiChildRoute(parent.federated);
  } catch (error) {
    if (
      error instanceof NotImplementedError &&
      error.feature === 'child_process.spawn.service-worker'
    )
      return error;
    throw error;
  }
  const transport = route.transport;
  const control = new HostChannel();
  const input = new HostChannel();
  const inbound = new EventEmitter();
  const closePorts = (): void => {
    retireEventEmitterListeners(inbound);
    control.port1.close();
    control.port2.close();
    input.port1.close();
    input.port2.close();
    route.close();
  };
  // The port buffers startup messages; the returned child must already be able to send.
  inbound.on('send', (payload) => control.port1.postMessage({ kind: 'ipc:message', payload }));
  inbound.on('disconnect-request', () => control.port1.postMessage({ kind: 'ipc:disconnect' }));
  const stdout = createChildOutput();
  const stderr = createChildOutput();
  const stdin = bindPortAsWritable(input.port1);
  const handle: ProcessHandle = (() => {
    try {
      return globalProcessManager.spawn(
        command,
        async (io) => {
          if (io.signal.aborted) {
            closePorts();
            return;
          }
          let caughtSignals = 0;
          io.onSignal((signal) => {
            if (!(caughtSignals & signalBit(signal))) return false;
            control.port1.postMessage({ kind: 'control:signal', signal });
            return true;
          });
          const host = noCoiChildHost();
          const token = crypto.randomUUID();
          const events = new HostChannel();
          await new Promise<void>((resolve) => {
            let settled = false;
            /** Its Worker is ended at the owner before its parent hears of its end (ADR-0673). */
            const end = (): void => {
              settled = true;
              try {
                host.end(token);
              } finally {
                events.port1.close();
                io.signal.removeEventListener('abort', cleanup);
                resolve();
                // Last: it calls the owner, which may not answer.
                closePorts();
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
            ownTarget(events.port1).onmessage = (event: MessageEvent) => {
              if (settled || event.data?.type !== 'error') return;
              stderr.push(`${event.data.message}\n`);
              finish(1);
            };
            ownTarget(control.port1).onmessage = (event: MessageEvent) => {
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
            host.start({
              token,
              init: {
                type: 'no-coi-child-init',
                pageMemory: inheritedPageMemory(),
                transport,
                pid: handle.pid,
                ppid: parent.pid,
                argv,
                cwd: plan.cwd,
                env,
                ipc: options.ipc,
                execArgv: options.execArgv ?? [],
                terminal: options.terminal,
                ...(evaluation === undefined ? {} : { eval: evaluation }),
                vmEngine,
              },
              transfer: [control.port2, input.port2],
              events: events.port2,
            });
          });
        },
        parent.pid,
        {
          ...nodeChildSpawnOptions(plan.cwd, parent.federated),
          remoteControl: {
            context: route.context,
            kill(pid, signal) {
              control.port1.postMessage({ kind: 'control:kill-tree', pid, signal });
              return true;
            },
            signal(pid, signal) {
              control.port1.postMessage({ kind: 'control:signal', signal, pid });
              return true;
            },
          },
        },
      );
    } catch (error) {
      closePorts();
      throw error;
    }
  })();
  route.context.callerPid = handle.pid;
  handle.on('stderr', (chunk) => stderr.push(chunk));
  return { handle, stdin, stdout, stderr, inbound };
}
