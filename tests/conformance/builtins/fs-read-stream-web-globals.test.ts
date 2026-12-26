/**
 * A guest's file streams take nothing from the web stream globals: a program that replaces them
 * (or a realm whose globals are the 'web-streams' absence's stand-ins) still reads every byte, in
 * Node's chunks. The guest's `fs.createReadStream` is Node's core `ReadStream` over `fs.read`
 * (`installRootStreams`), not rifty's `openReadable` one. Oracle: this process's own `node:fs`.
 */
import * as nodeFs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { resetSyncMirror } from '../../../packages/runtime-js/src/builtins/fs-sync-mirror.ts';
import fsModule, {
  promises as fsp,
  writeFileSync,
} from '../../../packages/runtime-js/src/builtins/fs.ts';
import { installRootStreams } from '../../../packages/runtime-js/src/builtins/process-streams.ts';

// The guest's `fs` stream members, as a program realm binds them.
installRootStreams(process);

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
    // The memory mirror paired with its async VFS, as a program realm's.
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
      expect(await sizes(fsModule.createReadStream as Reader, '/big.bin', options)).toBe(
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
