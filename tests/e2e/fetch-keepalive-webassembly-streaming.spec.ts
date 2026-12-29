import { fileURLToPath } from 'node:url';
import { type Page, expect, test } from '@playwright/test';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '');
const fetchKeepaliveModuleUrl = `/@fs${repoRoot}/packages/runtime-js/src/builtins/fetch-keepalive.ts`;

type StreamingApi = 'compileStreaming' | 'instantiateStreaming';

type RejectingSource = 'node-fetch-bad-url' | 'throwing-then' | 'guest-patched-promise';

/** A source that rejects: the call rejects with that very reason, once, as Node's awaits it first. */
async function runRejectingSourceCase(page: Page, api: StreamingApi, kind: RejectingSource) {
  await page.goto('/unit-harness.html');
  return await page.evaluate(
    async ({ api, kind, fetchKeepaliveUrl }) => {
      const { installFetchKeepalive } = (await import(/* @vite-ignore */ fetchKeepaliveUrl)) as {
        installFetchKeepalive(target: {
          fetch: typeof fetch;
          WebAssembly: typeof WebAssembly;
        }): void;
      };
      const target = {
        fetch: globalThis.fetch.bind(globalThis),
        WebAssembly: Object.create(globalThis.WebAssembly) as typeof WebAssembly,
      };
      installFetchKeepalive(target);
      const unhandled: string[] = [];
      const marker = new Error('marker');
      let markerReported = () => {};
      const reported = new Promise<void>((resolve) => {
        markerReported = resolve;
      });
      const onUnhandledRejection = (event: PromiseRejectionEvent) => {
        event.preventDefault();
        if (event.reason === marker) markerReported();
        else unhandled.push(String(event.reason));
      };
      globalThis.addEventListener('unhandledrejection', onUnhandledRejection);
      try {
        const thrown = new Error('then getter');
        // Node's fetch (installed on `target`): an unparsable URL rejects, no request made.
        const source =
          kind === 'throwing-then'
            ? ({
                get then() {
                  throw thrown;
                },
              } as unknown as PromiseLike<Response>)
            : target.fetch('http://[');
        // A guest may replace `Promise.resolve` and `then`; V8's call uses neither.
        const { resolve } = Promise;
        const { then } = Promise.prototype;
        if (kind === 'guest-patched-promise') {
          Promise.resolve = (() => {
            throw new Error('guest Promise.resolve');
          }) as typeof Promise.resolve;
          Promise.prototype.then = (() => {
            throw new Error('guest then');
          }) as typeof then;
        }
        let operation: Promise<unknown>;
        try {
          operation =
            api === 'compileStreaming'
              ? target.WebAssembly.compileStreaming(source)
              : target.WebAssembly.instantiateStreaming(source, {});
        } finally {
          Promise.resolve = resolve;
          Promise.prototype.then = then;
        }
        const reason = await operation.then(
          () => undefined,
          (error: unknown) => error,
        );
        // Rejections are reported in the order they went unhandled: once a marker rejected after the
        // source is reported, an unhandled source would have been too, before the late handler below.
        void Promise.reject(marker);
        await reported;
        const own =
          kind === 'throwing-then'
            ? thrown
            : await (source as Promise<Response>).then(
                () => undefined,
                (error: unknown) => error,
              );
        return {
          same: reason === own,
          reason: reason instanceof Error ? `${reason.name}: ${reason.message}` : String(reason),
          unhandled,
        };
      } finally {
        globalThis.removeEventListener('unhandledrejection', onUnhandledRejection);
      }
    },
    { api, kind, fetchKeepaliveUrl: fetchKeepaliveModuleUrl },
  );
}

async function runFunctionDescriptorCase(page: Page) {
  await page.goto('/unit-harness.html');
  return await page.evaluate(
    async ({ fetchKeepaliveUrl }) => {
      const { installFetchKeepalive } = (await import(/* @vite-ignore */ fetchKeepaliveUrl)) as {
        installFetchKeepalive(target: {
          fetch: typeof fetch;
          WebAssembly: typeof WebAssembly;
        }): void;
      };
      const target = {
        fetch: globalThis.fetch.bind(globalThis),
        WebAssembly: Object.create(globalThis.WebAssembly) as typeof WebAssembly,
      };
      const findDescriptor = (object: object, key: PropertyKey): PropertyDescriptor => {
        let owner: object | null = object;
        while (owner !== null) {
          const descriptor = Object.getOwnPropertyDescriptor(owner, key);
          if (descriptor !== undefined) return descriptor;
          owner = Object.getPrototypeOf(owner) as object | null;
        }
        throw new Error(`missing descriptor: ${String(key)}`);
      };
      const descriptorShape = (descriptor: PropertyDescriptor) => ({
        configurable: descriptor.configurable ?? null,
        enumerable: descriptor.enumerable ?? null,
        hasGetter: typeof descriptor.get === 'function',
        hasSetter: typeof descriptor.set === 'function',
        valueType: 'value' in descriptor ? typeof descriptor.value : null,
        writable: 'writable' in descriptor ? (descriptor.writable ?? null) : null,
      });
      const functionShape = (name: StreamingApi) => {
        const operation = target.WebAssembly[name];
        return {
          length: operation.length,
          methodDescriptor: descriptorShape(findDescriptor(target.WebAssembly, name)),
          name: operation.name,
          ownDescriptors: Reflect.ownKeys(operation).map((key) => {
            const descriptor = Object.getOwnPropertyDescriptor(operation, key);
            if (descriptor === undefined) throw new Error(`missing own descriptor: ${String(key)}`);
            return {
              descriptor: descriptorShape(descriptor),
              key: typeof key === 'symbol' ? key.toString() : key,
              primitiveValue:
                'value' in descriptor &&
                (typeof descriptor.value === 'string' || typeof descriptor.value === 'number')
                  ? descriptor.value
                  : null,
            };
          }),
        };
      };
      const before = {
        compileStreaming: functionShape('compileStreaming'),
        instantiateStreaming: functionShape('instantiateStreaming'),
      };
      installFetchKeepalive(target);
      const after = {
        compileStreaming: functionShape('compileStreaming'),
        instantiateStreaming: functionShape('instantiateStreaming'),
      };
      return { after, before };
    },
    { fetchKeepaliveUrl: fetchKeepaliveModuleUrl },
  );
}

for (const api of ['compileStreaming', 'instantiateStreaming'] as const) {
  for (const kind of ['node-fetch-bad-url', 'throwing-then', 'guest-patched-promise'] as const) {
    test(`Chromium WebAssembly.${api} rejects with its ${kind} source's own reason, nothing left unhandled`, async ({
      browserName,
      page,
    }) => {
      test.skip(browserName !== 'chromium', 'Rifty targets fresh Chromium');
      const result = await runRejectingSourceCase(page, api, kind);
      expect(result).toEqual({
        same: true,
        reason:
          kind === 'throwing-then' ? 'Error: then getter' : expect.stringMatching(/^TypeError: /u),
        unhandled: [],
      });
    });
  }
}

test('Chromium WebAssembly streaming calls preserve effective property, name, length, and own descriptors', async ({
  browserName,
  page,
}) => {
  test.skip(browserName !== 'chromium', 'Rifty targets fresh Chromium');
  const result = await runFunctionDescriptorCase(page);

  expect(result.after).toEqual(result.before);
});
