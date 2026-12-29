import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { wasmStreamingProgram } from '../../../tests/browser-unit/fixtures/wasm-streaming-program.ts';
import { nodeFetch } from '../src/builtins/fetch/install.ts';
import { installWebAssemblyStreaming } from '../src/builtins/wasm-streaming.ts';

type Realm = Record<'WebAssembly' | 'Response' | 'Headers' | 'fetch', unknown>;

/** The program's lines in this Node, over the realm's own names. */
const run = (realm: Realm): Promise<string[]> =>
  new Promise((resolve) => {
    const lines: string[] = [];
    const console = {
      log: (...parts: unknown[]) => {
        // The server's rows are the browser's (`node-file-parity.spec.ts`): no host fetch reaches it here.
        if (parts[0] !== 'fetched' && parts[0] !== 'not found') lines.push(parts.join(' '));
        if (parts[0] === 'last') resolve(lines);
      },
    };
    const names = { ...realm, console, require: createRequire(import.meta.url) };
    new Function(...Object.keys(names), wasmStreamingProgram)(...Object.values(names));
  });

const namespace = () =>
  Object.create(null, Object.getOwnPropertyDescriptors(WebAssembly)) as typeof WebAssembly;

describe('WebAssembly streaming calls', () => {
  it("are this Node's over rifty's Response", async () => {
    const target = { fetch, WebAssembly: namespace() };
    installWebAssemblyStreaming(target.WebAssembly);
    nodeFetch(target, fetch);
    const mine = await run(target as unknown as Realm);
    expect(mine).toEqual(await run({ WebAssembly: namespace(), Response, Headers, fetch }));
    expect(mine.length).toBeGreaterThan(50);
  });
});
