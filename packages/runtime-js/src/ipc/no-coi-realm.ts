/**
 * A Worker realm of a no-COI project as its creator holds it, a child process's or a thread's: its
 * route to the owner's files, its ports, its start at the owner and its end there (ADR-0673).
 */
import { inheritedPageMemory, ownTarget } from '@riftydev/io';
import { selectedVmEngineName } from '../builtins/vm/engine-name.ts';
import { noCoiChildHost } from './no-coi-child-host.ts';
import { openNoCoiChildRoute } from './no-coi-child-transport.ts';
import type { NoCoiChildInit } from './no-coi-child-worker.ts';

// Before a program's ports are counted (ADR-0447): these are rifty's.
const HostChannel = globalThis.MessageChannel;
/** Also taken before a program: its fake one gives two children one token. */
const randomUUID = crypto.randomUUID.bind(crypto);

type RealmProgram = Omit<NoCoiChildInit, 'type' | 'transport' | 'pageMemory' | 'vmEngine'>;

export interface NoCoiRealm {
  readonly context: ReturnType<typeof openNoCoiChildRoute>['context'];
  /** Buffers what is posted before the realm runs. */
  readonly control: MessagePort;
  readonly stdin: MessagePort;
  /** `failed`: its Worker's own error, or the owner's refusal to start it. */
  start(
    program: RealmProgram,
    transfer: readonly Transferable[],
    failed: (message: string) => void,
  ): void;
  /** Its Worker, if it was started, is ended at the owner before this returns; then its ports close. */
  end(): void;
}

/** `inherited`: the creator is itself a child or a thread. Throws the named refusal without a Service Worker. */
export function openNoCoiRealm(inherited: boolean): NoCoiRealm {
  const route = openNoCoiChildRoute(inherited);
  const vmEngine = selectedVmEngineName();
  const control = new HostChannel();
  const input = new HostChannel();
  let endWorker: (() => void) | undefined;
  return {
    context: route.context,
    control: control.port1,
    stdin: input.port1,
    start(program, transfer, failed) {
      const host = noCoiChildHost();
      const token = randomUUID();
      const events = new HostChannel();
      endWorker = () => {
        ownTarget(events.port1).onmessage = null;
        try {
          host.end(token);
        } finally {
          events.port1.close();
        }
      };
      ownTarget(events.port1).onmessage = (event: MessageEvent) => {
        if (event.data?.type === 'error') failed(event.data.message as string);
      };
      host.start({
        token,
        init: {
          type: 'no-coi-child-init',
          pageMemory: inheritedPageMemory(),
          transport: route.transport,
          vmEngine,
          ...program,
        },
        transfer: [control.port2, input.port2],
        moved: transfer,
        events: events.port2,
      });
    },
    end() {
      const ended = endWorker;
      endWorker = undefined;
      try {
        ended?.();
      } finally {
        for (const port of [control.port1, control.port2, input.port1, input.port2]) port.close();
        // Last: it calls the owner, which may not answer.
        route.close();
      }
    },
  };
}
