/** `registerInTime` where `register()` stays silent: which active service worker may serve on. Real ports, a clock of its own. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  SW_FRAME_VERSION,
  SW_PONG,
  SW_ROUTING_VERSION,
  type ServiceWorkerRegistrationTimeoutError,
  registerInTime,
} from '../src/index.ts';

const page = { baseURI: 'https://site.test/app/' };
beforeEach(() => {
  page.baseURI = 'https://site.test/app/';
  vi.stubGlobal('document', page);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function silent(scope: string, routingVersion: number | null = SW_ROUTING_VERSION) {
  let settle!: { resolve(value: unknown): void; reject(error: Error): void };
  const registering = new Promise((resolve, reject) => {
    settle = { resolve, reject };
  });
  const registration = {
    scope,
    active: {
      scriptURL: 'https://site.test/app/sw.js',
      postMessage(_: unknown, [port]: [MessagePort]) {
        if (routingVersion === null) return;
        port.postMessage({ type: SW_PONG, frameVersion: SW_FRAME_VERSION, routingVersion });
        port.close();
      },
    },
  };
  const container = {
    register: () => registering,
    getRegistration: async () => registration,
  } as unknown as ServiceWorkerContainer;
  return { container, registration, settle };
}
/** The clock runs until the wait ends. */
async function ended(wait: Promise<unknown>): Promise<unknown> {
  let over = false;
  const result = wait.then(
    (value) => value,
    (error: unknown) => error,
  );
  void result.then(() => {
    over = true;
  });
  while (!over) {
    await vi.advanceTimersByTimeAsync(500);
    await new Promise((resolve) => setImmediate(resolve));
  }
  return result;
}

it('the active one of the same script and scope serves on, told by the address as it was asked for', async () => {
  const { container, registration } = silent('https://site.test/app/');
  const wait = registerInTime(container, './sw.js#any', { scope: './' });
  page.baseURI = 'https://site.test/elsewhere/';
  expect(await ended(wait)).toBe(registration);
});

it.each([
  ['a wider scope', 'https://site.test/', SW_ROUTING_VERSION, ''],
  [
    'another protocol version',
    'https://site.test/app/',
    SW_ROUTING_VERSION + 1,
    "; the active one of that script does not answer this version's protocol",
  ],
  [
    'no answer',
    'https://site.test/app/',
    null,
    "; the active one of that script does not answer this version's protocol",
  ],
])('not one of %s: refused by name, the late answer at hand', async (_, scope, version, why) => {
  const { container, registration, settle } = silent(scope, version);
  const error = (await ended(
    registerInTime(container, './sw.js', { scope: './' }),
  )) as ServiceWorkerRegistrationTimeoutError;
  expect([error.name, error.message]).toEqual([
    'ServiceWorkerRegistrationTimeoutError',
    `./sw.js did not answer its registration as a service worker within 30000ms${why}`,
  ]);
  settle.resolve(registration);
  expect(await error.late).toBe(registration);
});
