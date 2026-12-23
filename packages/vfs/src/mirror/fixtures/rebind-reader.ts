// A guest Worker reading while the owner rebinds the buffer between two stores (ADR-0628 fault
// test): `/r/d` lists `a0…` in one, `b0…` in the other; a listing is one store's, whole, or none.
import { parentPort, workerData } from 'node:worker_threads';
import { ShmMirrorClient } from '../client.ts';

const { buffer, flags, names } = workerData as {
  buffer: SharedArrayBuffer;
  flags: SharedArrayBuffer;
  names: number;
};
const client = new ShmMirrorClient(buffer);
// [0] stop.
const shared = new Int32Array(flags);
const errors: string[] = [];
const seen = { a: 0, b: 0, declined: 0 };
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
  } catch (error) {
    errors.push(String(error));
  }
}
parentPort?.postMessage({ ...seen, errors });
