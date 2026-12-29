// A guest Worker reading one file while the owner overwrites its bytes in place (ADR-0628 fault
// test): every byte of a copy it accepts is the same one, or the copy spans two of the owner's turns.
import { parentPort, workerData } from 'node:worker_threads';
import { ShmMirrorClient } from '../client.ts';

const { buffer, flags, slot } = workerData as {
  buffer: SharedArrayBuffer;
  flags: SharedArrayBuffer;
  slot: number;
};
const client = new ShmMirrorClient(buffer);
// [0] stop, [1 + slot] whole copies so far.
const shared = new Int32Array(flags);
let mixed = 0;
parentPort?.postMessage('ready');
while (Atomics.load(shared, 0) === 0) {
  const bytes = client.readFileBytesSync('/r/c');
  if (bytes === undefined) continue;
  if (bytes.every((byte) => byte === bytes[0])) Atomics.add(shared, 1 + slot, 1);
  else mixed++;
}
parentPort?.postMessage({ mixed });
