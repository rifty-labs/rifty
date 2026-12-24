/** Browser node:zlib against Node’s native codecs (ADR-0573). */
import { promisify } from 'node:util';
import nodeZlib from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { ServerResponse } from '../../../packages/net/src/http/response.ts';
import { Buffer } from '../../../packages/runtime-js/src/builtins/buffer.ts';
import { loadBuiltin } from '../../../packages/runtime-js/src/builtins/index.ts';

const zlib = loadBuiltin('zlib') as unknown as typeof import('node:zlib');

const text = 'The quick brown fox 🦊 jumps over the lazy dog. '.repeat(40);

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const deflate = promisify(zlib.deflate);
const inflate = promisify(zlib.inflate);
const deflateRaw = promisify(zlib.deflateRaw);
const inflateRaw = promisify(zlib.inflateRaw);

const notImpl = (feature: string) =>
  expect.objectContaining({ name: 'NotImplementedError', feature }) as unknown as Error;

describe('node:zlib — round-trip (promisified)', () => {
  it('gzip → gunzip', async () => {
    expect(Buffer.from(await gunzip(await gzip(text))).toString()).toBe(text);
  });
  it('deflate → inflate', async () => {
    expect(Buffer.from(await inflate(await deflate(text))).toString()).toBe(text);
  });
  it('deflateRaw → inflateRaw', async () => {
    expect(Buffer.from(await inflateRaw(await deflateRaw(text))).toString()).toBe(text);
  });
});

describe('node:zlib — wire-compatible with real Node zlib (both directions)', () => {
  it('rifty.gzip output reads in Node.gunzipSync', async () => {
    expect(nodeZlib.gunzipSync(await gzip(text)).toString()).toBe(text);
  });
  it('Node.gzipSync output reads in rifty.gunzip', async () => {
    expect(Buffer.from(await gunzip(nodeZlib.gzipSync(Buffer.from(text)))).toString()).toBe(text);
  });
  it('rifty.deflate output reads in Node.inflateSync (zlib-wrapped)', async () => {
    expect(nodeZlib.inflateSync(await deflate(text)).toString()).toBe(text);
  });
  it('Node.deflateSync output reads in rifty.inflate', async () => {
    expect(Buffer.from(await inflate(nodeZlib.deflateSync(Buffer.from(text)))).toString()).toBe(
      text,
    );
  });
  it('rifty.deflateRaw output reads in Node.inflateRawSync (raw)', async () => {
    expect(nodeZlib.inflateRawSync(await deflateRaw(text)).toString()).toBe(text);
  });
  it('Node.deflateRawSync output reads in rifty.inflateRaw', async () => {
    expect(
      Buffer.from(await inflateRaw(nodeZlib.deflateRawSync(Buffer.from(text)))).toString(),
    ).toBe(text);
  });
});

describe('node:zlib — input shapes & callback contract', () => {
  it('callback receives (null, Buffer)', async () => {
    const buf = await new Promise<unknown>((resolve, reject) => {
      zlib.gzip(text, (err: Error | null, out: unknown) => (err ? reject(err) : resolve(out)));
    });
    expect(Buffer.isBuffer(buf)).toBe(true);
  });
  it('accepts a string (utf-8)', async () => {
    expect(Buffer.from(await gunzip(await gzip('hello'))).toString()).toBe('hello');
  });
  it('accepts a Uint8Array', async () => {
    const bytes = new TextEncoder().encode('hello');
    expect(Buffer.from(await gunzip(await gzip(bytes))).toString()).toBe('hello');
  });
  it('accepts an ArrayBuffer', async () => {
    const bytes = new TextEncoder().encode('hello');
    expect(Buffer.from(await gunzip(await gzip(bytes.buffer))).toString()).toBe('hello');
  });
  it('round-trips empty input', async () => {
    expect(Buffer.from(await gunzip(await gzip(''))).length).toBe(0);
  });
  it('accepts the level option — still round-trips', async () => {
    const compressed = await new Promise<Uint8Array>((resolve, reject) => {
      zlib.gzip(text, { level: 9 }, (err: Error | null, out: Uint8Array) =>
        err ? reject(err) : resolve(out),
      );
    });
    expect(nodeZlib.gunzipSync(compressed).toString()).toBe(text);
  });
  it('accepts info:false (the default) as a no-op — does not throw, round-trips', async () => {
    const compressed = await new Promise<Uint8Array>((resolve, reject) => {
      zlib.deflate(text, { info: false }, (err: Error | null, out: Uint8Array) =>
        err ? reject(err) : resolve(out),
      );
    });
    expect(nodeZlib.inflateSync(compressed).toString()).toBe(text);
  });
});

describe('node:zlib — corrupt input rejects with an Error (error-first holds)', () => {
  it('gunzip of garbage calls back with an Error', async () => {
    await expect(gunzip(Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]))).rejects.toBeInstanceOf(Error);
  });
});

// Node's gzip OS byte reflects its build target. Rifty uses the default OS code (ADR-0573).
function bytes(data: Uint8Array) {
  const result = Buffer.from(data);
  if (result[0] === 31 && result[1] === 139 && result[2] === 8) result[9] = 3;
  return result.toString('hex');
}

describe('node:zlib — wire and return shape against Node', () => {
  const flush = nodeZlib.constants.Z_SYNC_FLUSH;
  for (const options of [{ flush }, { windowBits: 9 }, { level: 1 }, { level: 9 }]) {
    it(`gzip ${JSON.stringify(options)}`, async () => {
      expect(bytes(await gzip(text, options))).toEqual(
        bytes(await promisify(nodeZlib.gzip)(text, options)),
      );
    });
  }
  it('gunzip finishFlush on truncated data', async () => {
    const partial = nodeZlib.gzipSync(text).subarray(0, -5);
    const options = { finishFlush: flush };
    expect(bytes(await gunzip(partial, options))).toEqual(
      bytes(await promisify(nodeZlib.gunzip)(partial, options)),
    );
  });
  it('deflate dictionary', async () => {
    const options = { dictionary: Buffer.from('quick brown fox') };
    expect(bytes(await deflate(text, options))).toEqual(
      bytes(await promisify(nodeZlib.deflate)(text, options)),
    );
  });
  for (const info of [true, 1]) {
    it(`gzip info: ${info}`, async () => {
      const run = async (api: typeof nodeZlib) => {
        const result = (await promisify(api.gzip)(text, { info: info as boolean })) as unknown as {
          buffer: Uint8Array;
          engine: object;
        };
        return { bytes: bytes(result.buffer), isGzip: result.engine instanceof api.Gzip };
      };
      expect(await run(zlib)).toEqual(await run(nodeZlib));
    });
  }
  it('gzipSync, gunzipSync, unzip and stream factories', async () => {
    const run = async (api: typeof nodeZlib) => {
      const data = api.gzipSync(text);
      const streams = [api.createGunzip(), api.createDeflate()];
      const classes = streams.map((s) => s.constructor.name);
      for (const s of streams) s.destroy();
      return [
        bytes(data),
        bytes(api.gunzipSync(data)),
        bytes(await promisify(api.unzip)(data)),
        classes,
      ];
    };
    expect(await run(zlib)).toEqual(await run(nodeZlib));
  });
});

describe('node:zlib — loud ceilings', () => {
  it('brotliCompress throws NotImplementedError', () => {
    expect(() => zlib.brotliCompress(Buffer.from(text), () => {})).toThrowError(
      notImpl('zlib.brotliCompress'),
    );
  });
  it('brotliDecompressSync throws NotImplementedError', () => {
    expect(() => zlib.brotliDecompressSync(Buffer.from(text))).toThrowError(
      notImpl('zlib.brotliDecompressSync'),
    );
  });
});

describe('node:zlib — gzip Transform stream', () => {
  async function collect(stream: {
    on(event: 'data', cb: (chunk: Uint8Array) => void): unknown;
    on(event: 'end', cb: () => void): unknown;
    on(event: 'error', cb: (err: Error) => void): unknown;
  }): Promise<Buffer> {
    const chunks: Uint8Array[] = [];
    await new Promise<void>((resolve, reject) => {
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('end', resolve);
      stream.on('error', reject);
    });
    return Buffer.concat(chunks);
  }

  it('createGzip emits gzip bytes readable by real Node zlib', async () => {
    const stream = zlib.createGzip();
    const output = collect(stream);

    stream.write(Buffer.from('hello '));
    stream.end('stream');

    const compressed = await output;
    expect(nodeZlib.gunzipSync(compressed).toString('utf8')).toBe('hello stream');
  });

  it('Gzip class is constructible and has the same stream behavior', async () => {
    const stream = new zlib.Gzip();
    const output = collect(stream);

    stream.end(text);

    const compressed = await output;
    expect(nodeZlib.gunzipSync(compressed).toString('utf8')).toBe(text);
  });

  it('Gzip options, flush, params, reset, bytesWritten and close', async () => {
    const run = async (api: typeof nodeZlib) => {
      const stream = api.createGzip({
        flush: api.constants.Z_SYNC_FLUSH,
        finishFlush: api.constants.Z_SYNC_FLUSH,
      });
      const output = collect(stream);
      stream.reset();
      stream.write('hello');
      await new Promise<void>((r) => stream.flush(api.constants.Z_SYNC_FLUSH, r));
      await new Promise<void>((r) => stream.params(1, api.constants.Z_DEFAULT_STRATEGY, r));
      stream.end(text);
      const data = await output;
      stream.close();
      return [bytes(data), stream.bytesWritten, stream.destroyed];
    };
    expect(await run(zlib)).toEqual(await run(nodeZlib));
  });

  it('destroy mid-write releases the Gzip handle as in Node', async () => {
    const run = async (api: typeof nodeZlib) => {
      const stream = api.createGzip() as ReturnType<typeof api.createGzip> & { _handle: unknown };
      const closed = new Promise<void>((resolve) => stream.on('close', resolve));
      stream.on('error', () => {});
      stream.write('hello ');
      const opened = stream._handle !== null;
      stream.destroy(new Error('client aborted mid-response'));
      await closed;
      return [opened, stream._handle, stream.closed];
    };
    expect(await run(zlib)).toEqual(await run(nodeZlib));
  });

  it('supports Vite compression middleware shape over ServerResponse', async () => {
    const res = new ServerResponse();
    const originalEnd = res.end;
    const originalWrite = res.write;
    const originalOn = res.on;
    const originalWriteHead = res.writeHead;
    let pendingStatus = 0;
    let started = false;
    let gzipStream: ReturnType<(typeof zlib)['createGzip']> | undefined;

    const start = (): void => {
      started = true;
      gzipStream = zlib.createGzip();
      res.setHeader('Content-Encoding', 'gzip');
      gzipStream.on('data', (chunk: Uint8Array) => {
        originalWrite.call(res, chunk);
      });
      gzipStream.on('end', () => {
        originalEnd.call(res);
      });
      originalOn.call(res, 'drain', () => gzipStream?.resume());
      originalWriteHead.call(res, pendingStatus || res.statusCode);
    };

    res.writeHead = function writeHead(status, reasonOrHeaders, maybeHeaders) {
      const headers = typeof reasonOrHeaders === 'string' ? maybeHeaders : reasonOrHeaders;
      if (headers) for (const key in headers) res.setHeader(key, headers[key]!);
      pendingStatus = status;
      return this;
    };
    res.write = function write(...args) {
      if (!started) start();
      if (!gzipStream) return originalWrite.call(this, ...args);
      return gzipStream.write.call(gzipStream, ...args);
    };
    res.end = function end(...args) {
      if (!started) start();
      if (!gzipStream) return originalEnd.call(this, ...args);
      return gzipStream.end.call(gzipStream, ...args);
    };

    res.setHeader('Content-Type', 'text/html');
    res.end(`<!doctype html>${'x'.repeat(2048)}`);

    const response = await ServerResponse.toResponse(res);
    const compressed = Buffer.from(await response.arrayBuffer());
    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(nodeZlib.gunzipSync(compressed).toString('utf8')).toContain('x'.repeat(2048));
  });
});

describe('node:zlib — maxOutputLength is honored (ERR_BUFFER_TOO_LARGE), not ignored', () => {
  it('rejects when decompressed output exceeds the cap — matching Node code', async () => {
    const big = nodeZlib.gzipSync(Buffer.from('x'.repeat(5000)));
    // Node's own error shape for the same call, as the oracle.
    const nodeErr = await new Promise<NodeJS.ErrnoException>((resolve) => {
      nodeZlib.gunzip(big, { maxOutputLength: 100 }, (e) => resolve(e as NodeJS.ErrnoException));
    });
    expect(nodeErr.code).toBe('ERR_BUFFER_TOO_LARGE');
    // rifty rejects with the same code.
    await expect(gunzip(big, { maxOutputLength: 100 })).rejects.toMatchObject({
      code: 'ERR_BUFFER_TOO_LARGE',
    });
  });
  it('succeeds when output fits within the cap', async () => {
    const small = nodeZlib.gzipSync(Buffer.from('tiny'));
    expect(Buffer.from(await gunzip(small, { maxOutputLength: 1000 })).toString()).toBe('tiny');
  });
});

describe('node:zlib — legacy top-level constant aliases are NON-enumerable (Node shape)', () => {
  it('aliases are readable but excluded from Object.keys / for…in', () => {
    expect(zlib.Z_BEST_COMPRESSION).toBe(9);
    expect(Object.keys(zlib)).not.toContain('Z_BEST_COMPRESSION');
    expect(Object.keys(zlib)).not.toContain('GZIP');
    // ...while the real members stay enumerable, like Node.
    expect(Object.keys(zlib)).toContain('gzip');
    expect(Object.keys(zlib)).toContain('constants');
  });
  it('matches Node: no Z_* alias appears in Object.keys', () => {
    const nodeAliasInKeys = Object.keys(nodeZlib).filter((k) => k.startsWith('Z_'));
    const riftyAliasInKeys = Object.keys(zlib).filter((k) => k.startsWith('Z_'));
    expect(riftyAliasInKeys).toEqual(nodeAliasInKeys); // both empty
  });
});

describe('node:zlib — constants (full real Node table + legacy aliases)', () => {
  it('exposes Z_* constants with real values', () => {
    expect(zlib.constants.Z_BEST_COMPRESSION).toBe(9);
    expect(zlib.constants.Z_NO_FLUSH).toBe(0);
    expect(zlib.constants.Z_FINISH).toBe(4);
    expect(zlib.constants.Z_DEFAULT_COMPRESSION).toBe(-1);
  });
  it('exposes BROTLI_* constants (pure data, even though brotli is a ceiling)', () => {
    expect(zlib.constants.BROTLI_PARAM_QUALITY).toBe(1);
    expect(zlib.constants.BROTLI_MAX_QUALITY).toBe(11);
  });
  it('mirrors the entire Node constants table', () => {
    for (const [k, v] of Object.entries(nodeZlib.constants)) {
      expect(zlib.constants[k as keyof typeof zlib.constants]).toBe(v);
    }
  });
  it('exposes legacy top-level Z_* aliases (Node shape)', () => {
    expect(zlib.Z_BEST_COMPRESSION).toBe(9);
  });
  it('exposes the codes map', () => {
    expect(zlib.codes.Z_OK).toBe(0);
    expect(zlib.codes['0']).toBe('Z_OK');
  });
  it('codes is frozen, matching Node (constants is NOT frozen in Node — matched too)', () => {
    expect(Object.isFrozen(zlib.codes)).toBe(true);
    expect(Object.isFrozen(zlib.codes)).toBe(Object.isFrozen(nodeZlib.codes));
    expect(Object.isFrozen(zlib.constants)).toBe(Object.isFrozen(nodeZlib.constants));
  });
});

// Node's thread pool can finish Z_FINISH before params runs. Never race native
// deflateParams against deflate in CI. Pin that observed Node v24.16.0 order.
it('params from finish cannot overwrite an in-flight deflate block', async () => {
  const d = zlib.createDeflate();
  const events: unknown[] = [];
  d.on('data', (chunk) => events.push(chunk.toString('hex')));
  d.on('finish', () => {
    events.push('finish');
    d.params(1, 0, () => events.push('params'));
  });
  d.on('error', (e: NodeJS.ErrnoException) => events.push([e.code, e.errno, e.message]));
  d.on('end', () => events.push('end'));
  await new Promise<void>((resolve) => {
    d.once('close', resolve);
    d.end('hello');
  });
  expect(events).toEqual(['789c', 'finish', ['Z_STREAM_ERROR', -2, 'stream error']]);
});

// Node v24.16.0 accepts both pipelines. Do not race the native pool in CI.
it.each([false, true])('pipelined params preserves all input (extra write %s)', async (extra) => {
  const d = zlib.createDeflate({ level: extra ? 9 : 6 });
  const chunks: Uint8Array[] = [];
  const before = 'hello '.repeat(extra ? 100 : 1);
  const after = 'world '.repeat(extra ? 200 : 0);
  let called = 0;
  await new Promise<void>((resolve, reject) => {
    d.on('data', (c) => chunks.push(c));
    d.once('error', reject);
    d.once('end', resolve);
    d.write(before);
    d.params(extra ? 0 : 1, extra ? 0 : zlib.constants.Z_FILTERED, () => called++);
    if (extra) d.write(after);
    d.end('!');
  });
  expect(called).toBe(1);
  expect(nodeZlib.inflateSync(Buffer.concat(chunks)).toString()).toBe(`${before + after}!`);
});
