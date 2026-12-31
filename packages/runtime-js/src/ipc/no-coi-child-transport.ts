import {
  NotImplementedError,
  browserGlobals,
  cpuWaits,
  ownTarget,
} from '@riftydev/io/internal/primitives';
import type { KernelSyncApi } from '@riftydev/kernel';
// Not the root or `./internal`: ProcessManager and Worker stdio would join the owner's start graph.
import {
  decodeReply,
  decodeRequest,
  encodeBinaryReply,
  encodeBinaryRequest,
  encodeReply,
  encodeRequest,
  getKernelHandlers,
  isFileCall,
} from '@riftydev/kernel/internal/rpc';
import { syncMirror, writeCount } from '@riftydev/vfs/internal';
import type { SerializedRuntimeError } from '../protocol.ts';
import { serializeRuntimeError } from '../worker-fs-rpc.ts';
import type { AskByFile } from './child-reply-file.ts';
import { installRuntimeJsFsHandlers } from './fs-handlers.ts';
import { markOwnerUnanswered } from './owner-unanswered.ts';

export const NO_COI_CHILD_NAME = 'rifty-no-coi-node-child/v1';
/** The npm image answers only what rifty's own npm does not have (`npmImageMode: 'fallback'`). */
export interface NoCoiNpmFallback {
  /** The original npm's registry; `null`: none is connected. */
  readonly registry: string | null;
}

export interface NoCoiChildTransport {
  readonly endpoint: string;
  readonly httpRegistry?: string;
  readonly npmImageUrl?: string;
  readonly npmFallback?: NoCoiNpmFallback;
  readonly allowedCommands?: readonly string[];
  readonly workerUrl: string;
}
let transport: NoCoiChildTransport | null = null;
let ownerImageUrl: string | undefined;
let ownerFallback: NoCoiNpmFallback | undefined;
export function noCoiNpmImageUrl(): string | undefined {
  return transport?.npmImageUrl ?? ownerImageUrl;
}
export function noCoiNpmFallback(): NoCoiNpmFallback | undefined {
  return transport?.npmFallback ?? ownerFallback;
}
let ownerCommands: (() => readonly string[] | undefined) | undefined;
export function assertProjectCommand(
  name: string,
  allowed = transport?.allowedCommands ?? ownerCommands?.(),
): void {
  if (allowed && !allowed.includes(name))
    throw Object.assign(new Error(`Command is prohibited: ${name}`), { code: 'EACCES' });
}

interface ChildCaller {
  callerPid: number;
  /** Ends with the child, as on a kernel ring (SyncRpcCallerContext). */
  readonly detached: AbortSignal;
}

interface Caller {
  /** The kernel finds the Worker a call came by through this object: those under a child call as it. */
  readonly context: ChildCaller;
  readonly ended: AbortSignal;
  /** An answer the disk had no room for (ADR-0737), until it is taken or the next question asked. */
  held?: { readonly number: number; readonly answer: Uint8Array } | undefined;
  hold(number: number, answer: Uint8Array): void;
  end(): void;
}

const callers = new Map<string, Caller>();

/** `within`: the process that started it, whose end ends it too. */
function admitCaller(token: string, within?: Caller): Caller {
  const lifetime = new AbortController();
  const caller: Caller = {
    context: within?.context ?? { callerPid: 0, detached: lifetime.signal },
    ended: lifetime.signal,
    hold(number, answer) {
      caller.held = { number, answer };
    },
    end() {
      callers.delete(token);
      lifetime.abort();
    },
  };
  callers.set(token, caller);
  within?.ended.addEventListener('abort', caller.end, { once: true, signal: lifetime.signal });
  return caller;
}

function liveCaller(token: string): Caller {
  const caller = callers.get(token);
  if (caller === undefined) throw new Error('child filesystem route is no longer live');
  return caller;
}

export function callerOf(endpoint: string): string {
  // `globalThis.`: no free `URL` in a bundle that also holds a class named `URL` (builtins/url.ts).
  return new globalThis.URL(endpoint).searchParams.get('caller')!;
}

/** This child, for {@link noCoiCallerEnded}. */
export function noCoiCaller(): string {
  return callerOf(noCoiChildTransport().endpoint);
}

/** In the owner: ends with that very process, where a call's `detached` ends with the child above it. */
export function noCoiCallerEnded(caller: string): AbortSignal {
  return liveCaller(caller).ended;
}

/** A child tells the owner of each process it starts, and of its end. */
const CHILD_CALLER = 'child.caller';
let tellOwner: KernelSyncApi['call'] | undefined;

export function openNoCoiChildRoute(inherited: boolean): {
  transport: NoCoiChildTransport;
  context: ChildCaller;
  close(): void;
} {
  const base = noCoiChildTransport();
  const token = crypto.randomUUID();
  // `globalThis.`: see `callerOf`.
  const endpoint = new globalThis.URL(base.endpoint);
  endpoint.searchParams.set('caller', token);
  const { context, end } = admitCaller(token);
  if (!inherited)
    return {
      transport: { ...base, endpoint: endpoint.href, allowedCommands: ownerCommands?.() },
      context,
      close: end,
    };
  const tell = tellOwner;
  if (tell === undefined) throw new Error('a no-COI child has no route to its owner');
  tell(CHILD_CALLER, { token, within: noCoiCaller() });
  return {
    transport: { ...base, endpoint: endpoint.href },
    context,
    close: () => {
      end();
      try {
        tell(CHILD_CALLER, { token, ended: true });
      } catch {
        // Unanswered: the owner ends it with the child's Worker, or with the caller it is within;
        // never a throw into the parent's guest (ADR-0673).
      }
    },
  };
}

/** `call`: a child's own calls to its owner. */
export function setNoCoiChildTransport(
  value: NoCoiChildTransport,
  call?: KernelSyncApi['call'],
): void {
  transport = value;
  tellOwner = call;
}

export function noCoiChildTransport(): NoCoiChildTransport {
  if (transport === null)
    throw new NotImplementedError(
      'child_process.spawn.service-worker',
      'no-COI Node children require a rifty Service Worker that intercepts the child Worker',
    );
  return transport;
}

/**
 * The live caller `endpoint` names: its `end` refuses what that child still asks, and ends those
 * started within it (ADR-0673). `null`: that caller is gone.
 */
export function noCoiRouteCaller(
  endpoint: string,
): { end(): void; hold(number: number, answer: Uint8Array): void } | null {
  return callers.get(callerOf(endpoint)) ?? null;
}

let unbridged: string | undefined;
/**
 * One value in the owner and its children, another in the next sandbox: the bridge's path. Without
 * a bridge (`skipServiceWorker`) there are no children: this realm's own.
 */
export function noCoiSandboxId(): string {
  if (transport !== null) return new globalThis.URL(transport.endpoint).pathname;
  unbridged ??= crypto.randomUUID();
  return unbridged;
}

/** The number of a question whose answer is held: shorter than any question. */
const TICKET_BYTES = 4;
export function heldTicket(number: number): Uint8Array {
  const bytes = new Uint8Array(TICKET_BYTES);
  for (let i = 0; i < TICKET_BYTES; i += 1) bytes[i] = number >>> (8 * i);
  return bytes;
}

let childRequestsStopped = false;
const unanswered = new Promise<never>(() => {});
/**
 * The page stops the owner before its final flush (ADR-0697): a child's question, by either way, gets no
 * answer, so nothing lands and no error reaches a live child; it waits until the owner's end ends it.
 */
export function stopNoCoiChildRequests(): void {
  childRequestsStopped = true;
}

/** One reading of a child's question, whichever way it came. */
export async function answerNoCoiChild(bytes: unknown, caller: string): Promise<Uint8Array> {
  if (childRequestsStopped) return unanswered;
  const answer = await readQuestion(bytes, caller);
  return childRequestsStopped ? unanswered : answer;
}

async function readQuestion(bytes: unknown, caller: string): Promise<Uint8Array> {
  try {
    if (!(bytes instanceof Uint8Array)) throw new TypeError('child FS request must be bytes');
    const asking = liveCaller(caller);
    const { context, held } = asking;
    if (bytes.length === TICKET_BYTES) {
      // One that comes late, its child gone on, must not take the next one's.
      let number = 0;
      for (let i = 0; i < TICKET_BYTES; i += 1) number += (bytes[i] as number) * 2 ** (8 * i);
      if (held?.number !== number)
        throw new Error('this answer is no longer held; mutation outcome unknown');
      asking.held = undefined;
      return held.answer;
    }
    asking.held = undefined;
    const value = await getKernelHandlers().dispatch(decodeRequest(bytes), context);
    return value instanceof Uint8Array
      ? encodeBinaryReply(value)
      : encodeReply({ ok: true, value });
  } catch (error) {
    return encodeReply({ ok: false, error: serializeRuntimeError(error) });
  }
}

/** The owner serves its current policy-wrapped FS, never a snapshot. */
export function installNoCoiChildFsOwner(
  target: EventTarget,
  installRegistry: (config: string | undefined) => void,
  commands?: () => readonly string[] | undefined,
): void {
  ownerCommands = commands;
  let registry: string | undefined;
  const configure = (event: Event) => {
    const frame = (event as MessageEvent).data;
    if (!event.isTrusted || frame?.type !== 'no-coi-http-registry') return;
    target.removeEventListener('message', configure);
    ownerImageUrl = frame.npmImageUrl;
    ownerFallback = frame.npmFallback;
    registry = frame.config;
    installRegistry(registry);
  };
  target.addEventListener('message', configure);
  target.addEventListener('message', ((event: MessageEvent) => {
    if (event.data?.type !== 'no-coi-child-fs-connect') return;
    const port = event.ports[0];
    if (
      !port ||
      typeof event.data.endpoint !== 'string' ||
      typeof event.data.workerUrl !== 'string'
    )
      throw new TypeError('invalid no-COI child bridge');
    setNoCoiChildTransport({
      endpoint: event.data.endpoint,
      workerUrl: event.data.workerUrl,
      ...(ownerImageUrl ? { npmImageUrl: ownerImageUrl } : {}),
      ...(ownerFallback ? { npmFallback: ownerFallback } : {}),
      ...(registry ? { httpRegistry: registry } : {}),
    });
    const handlers = getKernelHandlers();
    installRuntimeJsFsHandlers(handlers, syncMirror, undefined, writeCount);
    handlers.register(CHILD_CALLER, (raw) => {
      const call = raw as { token: string; within: string } | { token: string; ended: true };
      if ('ended' in call) callers.get(call.token)?.end();
      else admitCaller(call.token, liveCaller(call.within));
      return null;
    });
    ownTarget(port).onmessage = async (request: MessageEvent) => {
      const reply = request.ports[0];
      if (!reply) return;
      reply.postMessage(await answerNoCoiChild(request.data?.bytes, request.data?.caller));
      reply.close();
    };
  }) as EventListener);
}

/** As the Service Worker's `SYNC_FS_TIMEOUT_MS`. */
export const REPLY_TIMEOUT_MS = 30_000;

/**
 * Blocks only this child Worker; the owner stays async. `byFile`: the way chosen at its start
 * (`child-reply-file.ts`), else a synchronous XHR.
 */
export function createNoCoiChildSyncApi(endpoint: string, byFile?: AskByFile): KernelSyncApi {
  const NativeXHR = browserGlobals().XMLHttpRequest;
  // `globalThis.`: see `callerOf`.
  const marked = new globalThis.URL(endpoint).searchParams.get('answers') === 'marked';
  const askFile = (method: string, bytes: Uint8Array): Uint8Array => {
    const answer = cpuWaits(isFileCall(method), () => byFile?.(bytes));
    // Done once: only its answer comes the other way.
    if (typeof answer === 'number') return askServiceWorker(method, heldTicket(answer));
    if (answer) return answer;
    const error = new Error('child filesystem transport failed (504); mutation outcome unknown');
    markOwnerUnanswered(error);
    throw error;
  };
  const askServiceWorker = (method: string, bytes: Uint8Array): Uint8Array => {
    const xhr = new NativeXHR();
    xhr.open('POST', endpoint, false);
    xhr.responseType = 'arraybuffer';
    xhr.timeout = 35_000;
    cpuWaits(isFileCall(method), () => xhr.send(bytes as Uint8Array<ArrayBuffer>));
    // A marking SW (service-worker `sync-fs-bridge.ts`) sets it on every answer; without it a host
    // server, proxy or page fallback answered: SW gone, Worker outside its scope, engine not intercepting.
    if (marked && xhr.getResponseHeader('Rifty-Sync-Fs') === null)
      throw new NotImplementedError(
        'child_process.spawn.service-worker',
        `the rifty Service Worker did not intercept this child Worker (HTTP ${xhr.status})`,
      );
    if (xhr.status !== 200) {
      const error = new Error(
        `child filesystem transport failed (${xhr.status}); mutation outcome unknown`,
      );
      if (marked && xhr.status === 504) markOwnerUnanswered(error);
      throw error;
    }
    return new Uint8Array(xhr.response as ArrayBuffer);
  };
  const ask = byFile ? askFile : askServiceWorker;
  const exchange = (method: string, bytes: Uint8Array): unknown => {
    const reply = decodeReply(ask(method, bytes));
    if (reply.ok) return reply.value;
    // Its stack is of the owner's realm.
    const { stack: _, ...fields } = (reply.error ?? {
      name: 'Error',
      message: 'invalid child filesystem error reply',
    }) as SerializedRuntimeError;
    const error = Object.assign(new Error(fields.message), fields);
    if (fields.feature !== undefined) Object.setPrototypeOf(error, NotImplementedError.prototype);
    throw error;
  };
  return {
    call: (method, payload) => exchange(method, encodeRequest({ method, payload })),
    callBinary: (method, payload) => exchange(method, encodeBinaryRequest(method, payload)),
  };
}
