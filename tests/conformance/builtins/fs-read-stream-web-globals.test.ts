/**
 * Node's file streams take nothing from the web stream globals: a program that replaces them before
 * it reads still reads every byte, in the same chunks. Rifty's read goes through the async VFS's
 * `openReadable` (the parity runner's mirror has none: out of its reach), rifty's own I/O over the
 * host's `ReadableStream` captured at load. Oracle: this process's own `node:fs` over the same bytes.
 */
import * as nodeFs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createReadStream } from '../../../packages/runtime-js/src/builtins/fs-streams.ts';
import { resetSyncMirror } from '../../../packages/runtime-js/src/builtins/fs-sync-mirror.ts';
import { promises as fsp, writeFileSync } from '../../../packages/runtime-js/src/builtins/fs.ts';

afterEach(() => {
  resetSyncMirror();
});

const NAMES = [
  'ReadableStream',
  'ReadableStreamDefaultReader',
  'ReadableStreamBYOBReader',
  'ReadableByteStreamController',
  'ReadableStreamDefaultController',
  'WritableStream',
  'TransformStream',
] as const;

type Reader = (path: string, options?: object) => NodeJS.EventEmitter;

const sizes = (open: Reader, path: string, options?: object): Promise<string> =>
  new Promise((done) => {
    const seen: number[] = [];
    open(path, options)
      .on('data', (chunk: Uint8Array) => seen.push(chunk.length))
      .on('error', (error: Error) => done(`error ${error.message}`))
      .on('close', () => done(seen.join(',')));
  });

const READS: readonly (object | undefined)[] = [
  undefined,
  { highWaterMark: 50_000 },
  { start: 10, end: 70_009, highWaterMark: 30_000 },
];

it('createReadStream reads past replaced web stream globals, in Node chunks', async () => {
  const bytes = new Uint8Array(200_000).fill(7);
  const dir = mkdtempSync(join(tmpdir(), 'rifty-read-stream-'));
  const saved = NAMES.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
  try {
    // The memory mirror paired with its async VFS, as a program realm's (`createReadStream` reads it).
    resetSyncMirror();
    nodeFs.writeFileSync(join(dir, 'big.bin'), bytes);
    writeFileSync('/big.bin', bytes);
    await fsp.access('/big.bin');
    for (const name of NAMES)
      Object.defineProperty(globalThis, name, {
        value: class {
          constructor() {
            throw new Error(`replaced ${name}`);
          }
        },
        writable: true,
        configurable: true,
      });
    for (const options of READS)
      expect(await sizes(createReadStream as Reader, '/big.bin', options)).toBe(
        await sizes(nodeFs.createReadStream as Reader, join(dir, 'big.bin'), options),
      );
  } finally {
    NAMES.forEach((name, i) => {
      const descriptor = saved[i];
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    });
    rmSync(dir, { recursive: true, force: true });
  }
});
