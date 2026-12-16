/** Browser ceiling names and messages are a rifty contract. Node runs these codecs. */
import nodeZlib from 'node:zlib';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, describe, expect, it } from 'vitest';
import { loadBuiltin } from '../../../packages/io/src/builtin-registry.ts';
import { ensureRuntimeJsBuiltinsRegistered } from '../../../packages/runtime-js/src/builtins/index.ts';
import { runNodeEntry } from '../../../packages/runtime-js/src/builtins/node-entry.ts';
import { resetKeepalive } from '../../../packages/runtime-js/src/internal/event-loop-keepalive.ts';

type OneShot = 'gzip' | 'gunzip' | 'deflate' | 'inflate' | 'deflateRaw' | 'inflateRaw' | 'unzip';
const none = (codec: string): string =>
  `${codec} not implemented yet; node:zlib has no working alternative`;

const CEILINGS = {
  brotliCompress: 'brotli',
  brotliCompressSync: 'brotli',
  brotliDecompress: 'brotli',
  brotliDecompressSync: 'brotli',
  createBrotliCompress: 'brotli',
  createBrotliDecompress: 'brotli',
  BrotliCompress: 'brotli',
  BrotliDecompress: 'brotli',
  zstdCompress: 'zstd',
  zstdCompressSync: 'zstd',
  zstdDecompress: 'zstd',
  zstdDecompressSync: 'zstd',
  createZstdCompress: 'zstd',
  createZstdDecompress: 'zstd',
  ZstdCompress: 'zstd',
  ZstdDecompress: 'zstd',
};

ensureRuntimeJsBuiltinsRegistered();
const zlib = loadBuiltin('node:zlib') as Record<string, unknown>;
// Guest util.promisify, including unzip.
const { promisify } = loadBuiltin('node:util') as {
  promisify: typeof import('node:util').promisify;
};

function isNotImplemented(error: unknown): error is Error & { feature: string } {
  return error instanceof Error && error.name === 'NotImplementedError';
}

/** Argument shapes probed: none, and a valid one-shot `(buf, cb)` call. */
const PROBE_ARGS: ReadonlyArray<readonly unknown[]> = [[], [Buffer.from('x'), () => {}]];

/** The `NotImplementedError`s an export throws, called and constructed, per probe. */
function ceilingErrors(value: unknown): Array<Error & { feature: string }> {
  if (typeof value !== 'function') return [];
  const fn = value as (...args: unknown[]) => unknown;
  const errors: Array<Error & { feature: string }> = [];
  for (const args of PROBE_ARGS) {
    for (const invoke of [
      () => Reflect.apply(fn, undefined, args),
      () => Reflect.construct(fn, args),
    ]) {
      try {
        const made = invoke() as { destroy?: () => void } | undefined;
        made?.destroy?.();
      } catch (error) {
        if (isNotImplemented(error)) errors.push(error);
      }
    }
  }
  return errors;
}

describe('node:zlib ceilings — the closed list matches the module', () => {
  it('every throwing export is a CEILINGS row, every row throws, the rest run', () => {
    const exported = Reflect.ownKeys(zlib).filter(
      (key): key is string => typeof key === 'string' && typeof zlib[key] === 'function',
    );
    const throwing = exported.filter((key) => ceilingErrors(zlib[key]).length > 0);
    expect(throwing.sort()).toEqual(Object.keys(CEILINGS).sort());
    const node = Object.entries(nodeZlib)
      .filter(([, v]) => typeof v === 'function')
      .map(([k]) => k);
    expect(exported.sort()).toEqual(node.sort());
  });
});

describe('node:zlib ceilings — the message states there is no alternative', () => {
  for (const [name, codec] of Object.entries(CEILINGS)) {
    it(name, () => {
      const errors = ceilingErrors(zlib[name]);
      expect(errors.length).toBeGreaterThan(0);
      for (const error of errors) {
        expect(error.feature).toBe(`zlib.${name}`);
        expect(error.message).toBe(`Not implemented: zlib.${name} (${none(codec)})`);
      }
    });
  }
});

describe('guest util.promisify against Node', () => {
  const text = 'BT /F1 12 Tf (Invoice number 42) Tj ET '.repeat(20);
  const encoded: Record<OneShot, (data: Buffer) => Buffer> = {
    gzip: nodeZlib.gunzipSync,
    deflate: nodeZlib.inflateSync,
    deflateRaw: nodeZlib.inflateRawSync,
    gunzip: nodeZlib.gzipSync,
    unzip: nodeZlib.gzipSync,
    inflate: nodeZlib.deflateSync,
    inflateRaw: nodeZlib.deflateRawSync,
  };
  for (const fn of Object.keys(encoded) as OneShot[]) {
    it(`guest util.promisify(zlib.${fn}) round-trips with real Node zlib`, async () => {
      const run = promisify(
        zlib[fn] as (data: Buffer, cb: (e: Error | null, r: Buffer) => void) => void,
      );
      const compressing = fn === 'gzip' || fn === 'deflate' || fn === 'deflateRaw';
      const output = compressing
        ? encoded[fn](Buffer.from(await run(Buffer.from(text))))
        : Buffer.from(await run(encoded[fn](Buffer.from(text))));
      expect(output.toString()).toBe(text);
    });
  }
});

describe('node:zlib — the pdf t1 command', () => {
  afterEach(() => {
    resetSyncMirror();
    resetKeepalive();
  });

  it('node -e inflateSync over a FlateDecode stream reads Node’s bytes', async () => {
    const vfs = new MemoryFsSync();
    setSyncMirror(vfs);
    const content = nodeZlib.deflateSync(Buffer.from('BT /F1 20 Tf (Kestrel Supply Co.) Tj ET'));
    vfs.mkdirSync('/work/attachments', { recursive: true });
    vfs.writeFileSync(
      '/work/attachments/invoice.pdf',
      Buffer.concat([
        Buffer.from('%PDF-1.4\n4 0 obj\n<< /Filter /FlateDecode >>\nstream\n', 'latin1'),
        content,
        Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1'),
      ]),
    );
    const source =
      'const fs=require("fs"),z=require("zlib");let s=fs.readFileSync("/work/attachments/invoice.pdf").toString("latin1"),m=s.match(/stream\\r?\\n([\\s\\S]*?)\\r?\\nendstream/),b=z.inflateSync(Buffer.from(m[1],"latin1"));fs.writeFileSync("/work/inflated",b)';
    await runNodeEntry({
      kind: 'eval',
      vfs,
      cwd: '/work',
      source,
      print: false,
      explicitCommonJs: false,
    });
    expect(Buffer.from(vfs.readFileBytesSync('/work/inflated'))).toEqual(
      nodeZlib.inflateSync(content),
    );
  });
});
