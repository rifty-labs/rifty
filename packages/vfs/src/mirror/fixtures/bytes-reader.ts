// A guest Worker reading one file while the owner overwrites its bytes in place (ADR-0628 fault
// test): every byte of a copy it accepts is the same one, or the copy spans two of the owner's turns.
import { parentPort, workerData } from 'node:worker_threads';
import { ShmMirrorClient } from '../client.ts';

const { buffer, flags } = workerData as { buffer: SharedArrayBuffer; flags: SharedArrayBuffer };
const client = new ShmMirrorClient(buffer);
const stop = new Int32Array(flags);
let whole = 0;
let mixed = 0;
parentPort?.postMessage('ready');
while (Atomics.load(stop, 0) === 0) {
  const bytes = client.readFileBytesSync('/r/c');
  if (bytes === undefined) continue;
  if (bytes.every((byte) => byte === bytes[0])) whole++;
  else mixed++;
}
parentPort?.postMessage({ whole, mixed });
