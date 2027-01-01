// `rmSync('/', { recursive: true })` of six entries at each distance from the end of the stack: memory drops them all first, then
// offers one op for each. What does the first flush() say of what is still on the disk, and what after the next write?
// node --no-warnings --experimental-transform-types rm-root.mjs     (TREE: another checkout)
import {
  SLOTS,
  TREE,
  answer,
  gate,
  load,
  near,
  perFile,
  replica,
  standingClock,
  unnamed,
} from './lib.mjs';

process.on('unhandledRejection', () => {});
process.on('uncaughtException', () => {});
const store = await load();
const bytes = new Uint8Array([7]);
let current;
const call = () => current.rmSync('/', { recursive: true });
const make = async (layout) => {
  const { pass } = gate();
  const { timers } = standingClock();
  const subject =
    layout === 'files' ? perFile(store, pass, timers) : await replica(store, pass, timers);
  for (const name of 'abcdef') subject.fs.writeFileSync(`/${name}`, bytes);
  await subject.fs.flush();
  current = subject.fs;
  return subject;
};
for (const layout of ['files', 'replica']) {
  for (let n = 0; n < 20; n += 1) {
    const { fs } = await make(layout);
    call();
    await answer(fs.flush());
  }
  const count = { threw: 0, silentAtOnce: 0, namedInPart: 0, silentAfterTheNextWrite: 0, waits: 0 };
  for (let height = 1; height < 62; height += 1)
    for (const slots of SLOTS) {
      const subject = await make(layout);
      if (near(height, slots, call) === undefined) continue;
      count.threw += 1;
      const first = await answer(subject.fs.flush());
      if (!first) {
        count.waits += 1;
        continue;
      }
      if ((await unnamed(subject, first)).length > 0)
        count[first.total === 0 ? 'silentAtOnce' : 'namedInPart'] += 1;
      subject.fs.writeFileSync('/later', bytes);
      const next = await answer(subject.fs.flush());
      if (next?.total === 0 && (await unnamed(subject, next)).length > 0)
        count.silentAfterTheNextWrite += 1;
    }
  console.log(layout, JSON.stringify(count));
}
console.log(TREE);
process.exit(0);
