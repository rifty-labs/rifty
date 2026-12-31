/// <reference lib="webworker" />
import { openHostBroadcastChannel } from '../../../packages/io/src/index.ts';

// Holds the owner's OPFS writes while the page asks; all of the owner is real.
// Owner-realm infrastructure: rifty's own channels never hold the realm (ADR-0529).
const channel = openHostBroadcastChannel('slow-disk-owner');
let gate: Promise<void> | null = null;
let open = () => {};
let held = 0;
channel.onmessage = ({ data }) => {
  if (data.hold === true)
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
  else if (data.hold === false) {
    gate = null;
    open();
  } else return;
  channel.postMessage({ holding: data.hold, held });
};
const createWritable = FileSystemFileHandle.prototype.createWritable;
FileSystemFileHandle.prototype.createWritable = async function (options) {
  if (gate) held++;
  await gate;
  return createWritable.call(this, options);
};
await import('../../../packages/workbench/src/workers/workbench-owner-bootstrap.ts');
