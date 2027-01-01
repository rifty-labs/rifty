// Per-file, sixteen lanes held past their report bound. `mkdir /p` throws near the end of the stack, ready and not marked as
// blocked; the ledger is read; `write /p/f` is queued behind it and returns; a third call, near the end too, lets `/p/f` go and
// throws before the record of its failure. Does `flush()` answer clean while `/p/f` is neither on the disk nor a failure?
// Code is cold in every trial: the report of a blocked op has to be compiled at the end of the stack.
// node --no-warnings --experimental-transform-types released-by-another-call.mjs     (TREE: another checkout)
import { registerHooks } from 'node:module';
import { SLOTS, TREE, answer, load, near, standingClock, turns } from './lib.mjs';

registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    const copy = /\?copy=\d+$/.exec(context.parentURL ?? '');
    return copy && found.url.startsWith('file:') && !found.url.includes('?')
      ? { ...found, url: found.url + copy[0] }
      : found;
  },
});
process.on('unhandledRejection', () => {});

const bytes = new Uint8Array([7]);
let current = { mkdirSync() {}, writeFileSync() {} };
const makeParent = () => current.mkdirSync('/p');
const writeOther = () => current.writeFileSync('/y', bytes);
makeParent();
writeOther();

let trials = 0;
let inReport = 0;
let clean = 0;
for (let height = 1; height < 45; height += 1)
  for (const slots of SLOTS) {
    trials += 1;
    const { OpfsFsSync } = await load(TREE, `?copy=${trials}`);
    const { timers, expire } = standingClock();
    const disk = new Set();
    let waiting = [];
    const io = (path) =>
      new Promise((resolve) => {
        waiting.push({
          path,
          land: () => {
            disk.add(path);
            resolve({});
          },
        });
      });
    const land = async (...held) => {
      for (let n = 0; n < 6; n += 1) {
        const now = waiting.filter(({ path }) => !held.includes(path));
        waiting = waiting.filter(({ path }) => held.includes(path));
        for (const write of now) write.land();
        await turns(1);
      }
    };
    const fs = new OpfsFsSync(
      { getDirectoryHandle: (name) => io(`/${name}`) },
      { readFile: io, writeFile: io, rm: io },
      { timers },
    );
    fs.isPersistenceClean('/');
    fs.mkdirSync('/first');
    for (let lane = 0; lane < 15; lane += 1) fs.writeFileSync(`/lane${lane}`, bytes);
    expire();
    current = fs;
    if (!near(60, [], makeParent) || !fs.hasPendingInside('/p')) continue;
    fs.isPersistenceClean('/');
    fs.writeFileSync('/p/f', bytes);
    fs.writeFileSync('/lane0', bytes);
    const error = near(height, slots, writeOther);
    if (/reportBlocked/.test(String(error?.stack))) inReport += 1;
    await land('/p', '/p/f');
    const flushed = fs.flush();
    await turns(2);
    await land('/p/f');
    const report = await answer(flushed, 4);
    const named = report?.anyFailure?.((path) => path === '/p/f' || path === '/');
    if (report && !named && !disk.has('/p/f')) clean += 1;
  }
console.log(
  `${clean} of ${trials}: a clean flush() for a write not saved; ${inReport} threw in the report (${TREE})`,
);
process.exit(0);
