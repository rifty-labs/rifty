import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { wasmStreamingProgram } from '../../../tests/browser-unit/fixtures/wasm-streaming-program.ts';
import { nodeFetch } from '../src/builtins/fetch/install.ts';
import { installWebAssemblyStreaming } from '../src/builtins/wasm-streaming.ts';

type Realm = Record<'WebAssembly' | 'Response' | 'Headers' | 'fetch', unknown>;

/** The hosts' own (`node-file-parity.spec.ts`): their fetch to the program's server, their `Function#toString`. */
const HOSTS = ['fetched', 'not found', 'text'];

/** The program's lines in this Node, over the realm's own names. */
const run = (realm: Realm): Promise<string[]> =>
  new Promise((resolve) => {
    const lines: string[] = [];
    const console = {
      log: (...parts: unknown[]) => {
        if (!HOSTS.includes(String(parts[0]))) lines.push(parts.join(' '));
        if (parts[0] === 'last') resolve(lines);
      },
    };
    const names = { ...realm, console, require: createRequire(import.meta.url) };
    new Function(...Object.keys(names), wasmStreamingProgram)(...Object.values(names));
  });

const namespace = () =>
  Object.create(null, Object.getOwnPropertyDescriptors(WebAssembly)) as typeof WebAssembly;

describe('WebAssembly streaming calls', () => {
  it("ask nothing of a program's Promise.prototype.then", async () => {
    const target = { fetch, WebAssembly: namespace() };
    installWebAssemblyStreaming(target.WebAssembly);
    nodeFetch(target, fetch);
    const own = new Error('source');
    const { then } = Promise.prototype;
    const calls = [
      () => target.WebAssembly.compileStreaming(Promise.reject(own)),
      () => target.WebAssembly.instantiateStreaming(Promise.reject(own), {}),
    ];
    for (const call of calls) {
      let made: Promise<unknown>;
      try {
        Promise.prototype.then = () => {
          throw new Error("the program's then");
        };
        made = call();
      } finally {
        Promise.prototype.then = then;
      }
      await expect(made).rejects.toBe(own);
    }
  });

  it("are this Node's over rifty's Response", async () => {
    const target = { fetch, WebAssembly: namespace() };
    installWebAssemblyStreaming(target.WebAssembly);
    nodeFetch(target, fetch);
    const mine = await run(target as unknown as Realm);
    expect(mine).toEqual(await run({ WebAssembly: namespace(), Response, Headers, fetch }));
    expect(mine.length).toBeGreaterThan(50);
  });
});
