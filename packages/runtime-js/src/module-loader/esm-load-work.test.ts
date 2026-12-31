/**
 * What loading the real pnpm guest's modules costs, counted: characters of source encoded again for
 * the transform store's key and searches for its line ends. Counted at the engine's own functions,
 * which run as they are. No builtin is registered here: the module's first import fails once its
 * source is transformed, and none of it is evaluated.
 */
import { readFileSync } from 'node:fs';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { createEsmTransformStoreClient, decodeEsmStorePut } from './esm-transform-store.ts';
import { createModuleLoader } from './loader.ts';

// Before the imports: the loader keeps the functions it finds when it loads.
const seen = vi.hoisted(() => {
  // `length`: the source's, no other text here has it.
  const calls = { length: -1, encoded: 0, decoded: 0, regExp: 0, indexOf: 0 };
  const { exec } = RegExp.prototype;
  const { indexOf } = String.prototype;
  const { encode } = TextEncoder.prototype;
  const { decode } = TextDecoder.prototype;
  const { apply } = Reflect;
  RegExp.prototype.exec = function (text) {
    // A pattern of line ends: others look the source over once or twice.
    if (text.length === calls.length && apply(indexOf, this.source, ['\\u2028']) !== -1)
      calls.regExp++;
    return apply(exec, this, [text]);
  };
  String.prototype.indexOf = function (search, from) {
    if (search.length === 1 && this.length === calls.length) calls.indexOf++;
    return apply(indexOf, this, [search, from]);
  };
  TextEncoder.prototype.encode = function (text) {
    if (text?.length === calls.length) calls.encoded++;
    return apply(encode, this, [text]);
  };
  TextDecoder.prototype.decode = function (...args) {
    const text = apply(decode, this, args);
    if (text.length === calls.length) calls.decoded++;
    return text;
  };
  return {
    calls,
    restore() {
      RegExp.prototype.exec = exec;
      String.prototype.indexOf = indexOf;
      TextEncoder.prototype.encode = encode;
      TextDecoder.prototype.decode = decode;
    },
  };
});
afterAll(seen.restore);

const PNPM = new URL('../../../../tests/node_modules/pnpm/', import.meta.url);

/** A session's store, as the owner keeps it. */
function session(files: Readonly<Record<string, string>>) {
  const records = new Map<string, Uint8Array>();
  const vfs = new MemoryFsSync();
  vfs.loadFixture(files);
  return async (file: string) => {
    const answers: string[] = [];
    // One process: its own loader and client.
    const loader = createModuleLoader(vfs, {
      cwd: '/work',
      esmTransformStore: createEsmTransformStoreClient({
        call: (_, payload) => {
          const record = records.get((payload as { key: string }).key);
          answers.push(record ? 'hit' : 'miss');
          return record ?? new Uint8Array(0);
        },
        callBinary: (_, frame) => {
          const put = decodeEsmStorePut(frame);
          if (put) records.set(put.key, put.record);
          return null;
        },
        admits: () => true,
      }),
    });
    await expect(loader.import(file, '/work/__entry__.mjs')).rejects.toThrow(
      `imported from ${file}`,
    );
    return answers;
  };
}

describe('the work of loading pnpm’s modules', () => {
  for (const [name, lines] of [
    ['pnpm.mjs', 277_644],
    ['worker.js', 12_642],
  ] as const)
    it(`${name}: its source is never encoded, its line ends are found without a pattern`, async () => {
      const source = readFileSync(new URL(`dist/${name}`, PNPM), 'utf8');
      const file = `/work/node_modules/pnpm/dist/${name}`;
      const manifest = readFileSync(new URL('package.json', PNPM), 'utf8');
      const run = session({ '/work/node_modules/pnpm/package.json': manifest, [file]: source });
      expect(source.split('\n').length - 1).toBe(lines);
      Object.assign(seen.calls, { length: source.length, encoded: 0, decoded: 0 });
      expect(await run(file)).toEqual(['miss']);
      const first = { ...seen.calls };
      // The second process renders the first one's plan: no parser reads the source.
      Object.assign(seen.calls, { encoded: 0, decoded: 0, regExp: 0, indexOf: 0 });
      expect(await run(file)).toEqual(['hit']);
      const { encoded, decoded, regExp, indexOf } = seen.calls;
      // Each line end once, and once more to find no further one of each of the four.
      expect({
        encoded: [first.encoded, encoded],
        decoded: [first.decoded, decoded],
        regExp,
        indexOf,
      }).toEqual({
        encoded: [0, 0],
        // The one read of the file: telling the store decodes nothing again.
        decoded: [1, 1],
        regExp: 0,
        indexOf: lines + 4,
      });
    }, 120_000);
});
