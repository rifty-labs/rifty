import type { ParityCase } from '../../src/types.ts';

// Recursion that overflows rejects where the program awaits it: no call before leaves a rejection
// nobody handles. The first form runs before anything else suspended.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30000,
  code: `
    let lost = 0;
    process.on('unhandledRejection', () => { lost++; });
    const loop = {};
    loop.next = loop;
    loop.kids = [loop];
    const forms = {
      'return await': async function walk(n) { return await walk(n.next); },
      'return': async function walk(n) { return walk(n.next); },
      'arrow': (() => { const walk = async (n) => walk(n.next); return walk; })(),
      'await': async function walk(n) { await walk(n.next); },
      'value': async function walk(n) { const v = await walk(n.next); return v; },
      'try': async function walk(n) { try { await walk(n.next); } finally { n.done = 1; } },
      'loop': async function walk(n) { for (const kid of n.kids) await walk(kid); },
      'for await': async function walk(n) { for await (const kid of n.kids.map(walk)); },
      'generator': async function walk(n) { for await (const x of (async function* () { yield await walk(n.next); })()); },
    };
    const from = (depth, fn) => (depth === 0 ? fn() : from(depth - 1, fn));
    (async () => {
      for (const [name, walk] of Object.entries(forms)) {
        const got = new Set();
        lost = 0;
        for (let i = 0; i < 12; i++) {
          await from(i * 3, () => walk(loop)).then(() => got.add('ok'), (e) => got.add(e.name));
          await new Promise((r) => setTimeout(r, 1));
        }
        console.log(name, [...got].join(), lost);
      }
    })();
  `,
};

export default c;
