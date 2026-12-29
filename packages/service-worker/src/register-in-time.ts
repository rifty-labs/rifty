import { SW_FRAME_VERSION, SW_PING, SW_PONG, SW_ROUTING_VERSION } from './protocol.ts';

/** With an active service worker of the same script the page need not wait longer (ADR-0642's bound). */
const EARLIER_AFTER_MS = 5_000;
const PONG_TIMEOUT_MS = 3_000;
export const REGISTRATION_TIMEOUT_MS = 30_000;

/** `register()` did not answer in time. Chromium goes on with it: `late` is its answer, when it comes. */
export class ServiceWorkerRegistrationTimeoutError extends Error {
  override readonly name = 'ServiceWorkerRegistrationTimeoutError';
  constructor(
    message: string,
    readonly late: Promise<ServiceWorkerRegistration>,
  ) {
    super(message);
  }
}

const after = <T>(ms: number, value: T): { readonly over: Promise<T>; stop(): void } => {
  let timer: ReturnType<typeof setTimeout>;
  const over = new Promise<T>((resolve) => {
    timer = setTimeout(resolve, ms, value);
  });
  return { over, stop: () => clearTimeout(timer) };
};

/** Within `ms`, else `null`. */
async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  const { over, stop } = after(ms, null);
  try {
    return await Promise.race([promise, over]);
  } finally {
    stop();
  }
}

/** Another protocol version, or none of rifty's, answers no ping. */
async function speaksOurProtocol(worker: ServiceWorker): Promise<boolean> {
  const { port1, port2 } = new MessageChannel();
  const answer = new Promise<boolean>((resolve) => {
    port1.onmessage = ({ data }) =>
      resolve(
        data?.type === SW_PONG &&
          data.frameVersion === SW_FRAME_VERSION &&
          data.routingVersion === SW_ROUTING_VERSION,
      );
  });
  worker.postMessage(
    { type: SW_PING, frameVersion: SW_FRAME_VERSION, routingVersion: SW_ROUTING_VERSION },
    [port2],
  );
  const speaks = await within(answer, PONG_TIMEOUT_MS);
  port1.close();
  return speaks === true;
}

/**
 * `register()` with an end. A server or a proxy that takes the script's request, or Chromium's own check
 * for a deploy, and never answers holds every `register()` of the page for ever. Then the active service worker
 * of the same script serves on, if it speaks this page's protocol; without one the wait ends in a named refusal.
 */
export async function registerInTime(
  container: Pick<ServiceWorkerContainer, 'register' | 'getRegistration'>,
  scriptUrl: string,
  options: RegistrationOptions,
  timeoutMs: number = REGISTRATION_TIMEOUT_MS,
): Promise<ServiceWorkerRegistration> {
  const registering = container.register(scriptUrl, options);
  registering.catch(() => {}); // may come after the wait
  const total = after(timeoutMs, null);
  try {
    const soon = await within(registering, Math.min(EARLIER_AFTER_MS, timeoutMs));
    if (soon !== null) return soon;
    let foreign = '';
    const useEarlier = async (): Promise<ServiceWorkerRegistration | null> => {
      const earlier = await container.getRegistration(options.scope);
      const active = earlier?.active;
      if (!earlier || active?.scriptURL !== new URL(scriptUrl, document.baseURI).href) return null;
      if (await speaksOurProtocol(active)) return earlier;
      foreign = '; the active one of that script speaks another protocol version';
      return null;
    };
    const registration = await Promise.race([
      registering,
      useEarlier().then((earlier) => earlier ?? registering),
      total.over,
    ]);
    if (registration !== null) return registration;
    throw new ServiceWorkerRegistrationTimeoutError(
      `${scriptUrl} did not answer its registration as a service worker within ${String(timeoutMs)}ms${foreign}`,
      registering,
    );
  } finally {
    total.stop();
  }
}
