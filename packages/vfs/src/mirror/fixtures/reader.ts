// A guest Worker's reads (ADR-0628 fault test): loops until told to stop, checks what it sees.
import { parentPort, workerData } from 'node:worker_threads';
import { ShmMirrorClient } from '../client.ts';

const { buffer, flags } = workerData as { buffer: SharedArrayBuffer; flags: SharedArrayBuffer };
const client = new ShmMirrorClient(buffer);
// [0] size of /r/c the owner finished writing, [1] stop.
const shared = new Int32Array(flags);
const errors: string[] = [];
let local = 0;
let declined = 0;
let listed = 0;
let last = -1;
// Ready once answering locally: the owner's writes (and a crossing to off) happen under a live reader.
while (client.lstatSync('/r/c') === undefined);
local++;
parentPort?.postMessage('ready');
while (Atomics.load(shared, 1) === 0 && errors.length < 5) {
  const written = Atomics.load(shared, 0);
  try {
    const stat = client.lstatSync('/r/c');
    if (stat === undefined) declined++;
    else {
      local++;
      const size = stat.size ?? -1;
      if (size < written) errors.push(`read ${size} after the owner wrote ${written}`);
      if (size < last) errors.push(`went back from ${last} to ${size}`);
      last = size;
    }
    const names = client.readdirSync('/r/d')?.map((entry) => Number(entry.name));
    if (names !== undefined && names.length > 0) {
      names.sort((a, b) => a - b);
      const first = names[0] as number;
      if (names.some((name, i) => name !== first + i)) errors.push(`torn listing ${names}`);
    }
    // A file in a subtree that comes and goes: absent, or whole.
    const big = client.statSyncOrNull('/r/big/a/f0');
    if (big != null && big.size !== 1)
      errors.push(`half-written /r/big/a/f0: ${JSON.stringify(big)}`);
    const moved = client.readdirSync('/r/s')?.map((entry) => entry.name);
    if (moved !== undefined) {
      listed++;
      if (moved.includes('m') === moved.includes('n'))
        errors.push(`moved dir in both or neither place: ${moved}`);
    }
  } catch (error) {
    errors.push(String(error));
  }
}
parentPort?.postMessage({ local, declined, listed, errors });
