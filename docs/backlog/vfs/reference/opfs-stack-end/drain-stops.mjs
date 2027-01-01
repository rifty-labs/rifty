// The replica, its code not run yet: `writeFileSync('/x')` at 1, 2, 3, … frames above the end of the stack, each error caught, until the
// drain has queued an op it cannot end, one whose promise got no executor (`settleOp` is missing: its compile did not fit). What the
// program sees then, and after a plain write with the stack free.
// node --no-warnings --experimental-transform-types drain-stops.mjs [frames]     one call only, the first, at that height (TREE: another checkout)
import { TREE, load, near, replica, turns } from './lib.mjs';

const rejections = new Set();
process.on('unhandledRejection', (error) => rejections.add(String(error)));
const store = await load();
const bytes = new Uint8Array([7]);
const pass = async () => {};
/** What came of `promise` in a second and a half of the host's time. */
const outcome = (promise) =>
  Promise.race([
    promise.then(
      (report) => (report ? `resolves, ${report.total} failures` : 'resolves'),
      (error) => `rejects with ${error.name}`,
    ),
    new Promise((resolve) => setTimeout(resolve, 1_500, 'not settled in 1 500 ms')),
  ]);
const files = new Map();
const { fs } = await replica(store, pass, undefined, files);
let current = { writeFileSync() {} };
const call = () => current.writeFileSync('/x', bytes);
call();
current = fs;

const endless = () => [...fs.scheduler.pending.values()].some((op) => op.settleOp === undefined);
const only = Number(process.argv[2] ?? 0);
let height = only > 0 ? only - 1 : 0;
let error;
do {
  height += 1;
  error = near(height, [], call);
} while (only === 0 && height < 2_000 && error !== undefined && !endless());
if (!endless()) console.log(`${height} frames: no such op`);
else {
  console.log(
    `${height} frames: writeFileSync('/x') ${error ? `throws ${error.name}` : 'returns'}; /x readable: ${fs.existsSync('/x')}`,
  );
  console.log(`flush(): ${await outcome(fs.flush())}`);
  console.log(`fence(): ${await outcome(fs.fence())}`);
  fs.writeFileSync('/later', bytes);
  console.log(
    `writeFileSync('/later'), flush(): ${await outcome(fs.flush())}, ${fs.scheduler.pending.size} ops pending`,
  );
  const again = await replica(store, pass, undefined, new Map(files));
  console.log(`opened again: ${[...again.fs.index.keys()].join(' ')}`);
  await turns(5);
}
console.log(`unhandled: ${[...rejections].join(' | ')} (${TREE})`);
process.exit(0);
