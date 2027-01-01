// A guest Worker reading while the owner rebinds the buffer between two stores (ADR-0628 fault
// test): `/r/d` lists `a0…` in one, `b0…` in the other, and
// `/r/c` is `size` bytes of `a` or of `b`; a listing or a file is one store's, whole, or none.
import { parentPort, workerData } from 'node:worker_threads';
import { ShmMirrorClient } from '../client.ts';

const { buffer, flags, names, size } = workerData as {
  buffer: SharedArrayBuffer;
  flags: SharedArrayBuffer;
  names: number;
  size: number;
};
const client = new ShmMirrorClient(buffer);
// [0] stop, [1] files read by every reader.
const shared = new Int32Array(flags);
const errors: string[] = [];
const seen = { a: 0, b: 0, files: { a: 0, b: 0 }, declined: 0 };
const A = 97;
const B = 98;
parentPort?.postMessage('ready');
while (Atomics.load(shared, 0) === 0 && errors.length < 5) {
  try {
    const listed = client.readdirSync('/r/d')?.map((entry) => entry.name);
    if (listed === undefined) seen.declined++;
    else {
      const store = listed[0]?.[0];
      const whole =
        (store === 'a' || store === 'b') &&
        listed.length === names &&
        listed.every((name) => name[0] === store);
      if (!whole)
        errors.push(`listing of neither store: ${listed.slice(0, 6)}… (${listed.length})`);
      else seen[store]++;
    }
    const bytes = client.readFileBytesSync('/r/c');
    if (bytes === undefined) seen.declined++;
    else {
      const first = bytes[0];
      if (
        bytes.length !== size ||
        (first !== A && first !== B) ||
        !bytes.every((byte) => byte === first)
      )
        errors.push(`file of neither store: ${bytes.length} bytes, first ${first}`);
      else {
        seen.files[first === A ? 'a' : 'b']++;
        Atomics.add(shared, 1, 1);
      }
    }
  } catch (error) {
    errors.push(String(error));
  }
}
parentPort?.postMessage({ ...seen, errors });
