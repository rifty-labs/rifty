import { NotImplementedError } from '@riftydev/io/internal/primitives';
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
} from '@riftydev/kernel/internal/rpc';
import { syncMirror } from '@riftydev/vfs/internal';
import { serializeRuntimeError } from '../worker-fs-rpc.ts';
import { installRuntimeJsFsHandlers } from './fs-handlers.ts';

export const NO_COI_CHILD_NAME = 'rifty-no-coi-node-child/v1';
export interface NoCoiChildTransport {
  readonly endpoint: string;
  readonly httpRegistry?: string;
  readonly npmImageUrl?: string;
  readonly allowedCommands?: readonly string[];
  readonly workerUrl: string;
}
let transport: NoCoiChildTransport | null = null;
let ownerImageUrl: string | undefined;
export function noCoiNpmImageUrl(): string | undefined {
  return transport?.npmImageUrl ?? ownerImageUrl;
}
let ownerCommands: (() => readonly string[] | undefined) | undefined;
export function assertProjectCommand(
  name: string,
  allowed = transport?.allowedCommands ?? ownerCommands?.(),
): void {
  if (allowed && !allowed.includes(name))
    throw Object.assign(new Error(`Command is prohibited: ${name}`), { code: 'EACCES' });
}

const callers = new Map<string, { callerPid: number }>();

export function openNoCoiChildRoute(inherited: boolean): {
  transport: NoCoiChildTransport;
  context: { callerPid: number };
  close(): void;
} {
  const base = noCoiChildTransport();
  const context = { callerPid: 0 };
  if (inherited) return { transport: base, context, close() {} };
  const token = crypto.randomUUID();
  // `globalThis.`: no free `URL` in a bundle that also holds a class named `URL` (builtins/url.ts).
  const endpoint = new globalThis.URL(base.endpoint);
  endpoint.searchParams.set('caller', token);
  callers.set(token, context);
  return {
    transport: { ...base, endpoint: endpoint.href, allowedCommands: ownerCommands?.() },
    context,
    close: () => {
      callers.delete(token);
    },
  };
}

export function setNoCoiChildTransport(value: NoCoiChildTransport): void {
  transport = value;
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
 * `token` answers as the caller `endpoint` names, until {@link dropNoCoiCaller}: a hosted child's own
 * route, so its end refuses what it still asks (ADR-0673). `null`: that caller is gone, or the token
 * is taken.
 */
export function aliasNoCoiCaller(endpoint: string, token: string): string | null {
  const url = new globalThis.URL(endpoint);
  const context = callers.get(url.searchParams.get('caller') ?? '');
  if (context === undefined || callers.has(token)) return null;
  callers.set(token, context);
  url.searchParams.set('caller', token);
  return url.href;
}

export function dropNoCoiCaller(token: string): void {
  callers.delete(token);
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
      ...(registry ? { httpRegistry: registry } : {}),
    });
    const handlers = getKernelHandlers();
    installRuntimeJsFsHandlers(handlers, syncMirror);
    port.onmessage = async (request: MessageEvent) => {
      const reply = request.ports[0];
      if (!reply) return;
      try {
        if (!(request.data?.bytes instanceof Uint8Array))
          throw new TypeError('child FS request must be bytes');
        const caller = callers.get(request.data.caller);
        if (caller === undefined) throw new Error('child filesystem route is no longer live');
        const decoded = decodeRequest(request.data.bytes);
        const value = await handlers.dispatch(decoded, caller);
        reply.postMessage(
          value instanceof Uint8Array ? encodeBinaryReply(value) : encodeReply({ ok: true, value }),
        );
      } catch (error) {
        reply.postMessage(encodeReply({ ok: false, error: serializeRuntimeError(error) }));
      } finally {
        reply.close();
      }
    };
  }) as EventListener);
}

/** Native synchronous XHR blocks only this child Worker; the owner stays async. */
export function createNoCoiChildSyncApi(endpoint: string): KernelSyncApi {
  const NativeXHR = XMLHttpRequest;
  // `globalThis.`: see `openNoCoiChildRoute`.
  const marked = new globalThis.URL(endpoint).searchParams.get('answers') === 'marked';
  const exchange = (bytes: Uint8Array): unknown => {
    const xhr = new NativeXHR();
    xhr.open('POST', endpoint, false);
    xhr.responseType = 'arraybuffer';
    xhr.timeout = 35_000;
    xhr.send(bytes as Uint8Array<ArrayBuffer>);
    // A marking SW (service-worker `sync-fs-bridge.ts`) sets it on every answer; without it a host
    // server, proxy or page fallback answered: SW gone, Worker outside its scope, engine not intercepting.
    if (marked && xhr.getResponseHeader('Rifty-Sync-Fs') === null)
      throw new NotImplementedError(
        'child_process.spawn.service-worker',
        `the rifty Service Worker did not intercept this child Worker (HTTP ${xhr.status})`,
      );
    // `status` 504: the SW's own timer, its owner or page alive and blocked (`sync-fs-bridge.ts`).
    if (xhr.status !== 200)
      throw Object.assign(
        new Error(`child filesystem transport failed (${xhr.status}); mutation outcome unknown`),
        { status: xhr.status },
      );
    const reply = decodeReply(new Uint8Array(xhr.response as ArrayBuffer));
    if (reply.ok) return reply.value;
    const error = reply.error ?? { name: 'Error', message: 'invalid child filesystem error reply' };
    throw Object.assign(new Error(error.message), error);
  };
  return {
    call: (method, payload) => exchange(encodeRequest({ method, payload })),
    callBinary: (method, payload) => exchange(encodeBinaryRequest(method, payload)),
  };
}
