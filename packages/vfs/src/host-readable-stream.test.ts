import { expect, it } from 'vitest';
import { MemoryVfs } from './memory.ts';

// What a host's `openReadable` gets: the realm's `ReadableStream` as `@riftydev/vfs` loaded, not
// the global at the call. A page that replaces the global later still gets the load-time class, transferable.
it('openReadable returns the load-time ReadableStream, whatever the global is at the call', async () => {
  const Native = globalThis.ReadableStream;
  const vfs = new MemoryVfs();
  await vfs.writeFile('/f.bin', new Uint8Array([1, 2, 3]));
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'ReadableStream');
  Object.defineProperty(globalThis, 'ReadableStream', {
    value: class {
      constructor() {
        throw new Error('replaced');
      }
    },
    writable: true,
    configurable: true,
  });
  try {
    const stream = await vfs.openReadable('/f.bin');
    expect(stream).toBeInstanceOf(Native);
    const moved = structuredClone(stream, { transfer: [stream as unknown as Transferable] });
    const { value } = await moved.getReader().read();
    expect([...(value ?? [])]).toEqual([1, 2, 3]);
  } finally {
    if (saved) Object.defineProperty(globalThis, 'ReadableStream', saved);
  }
});
