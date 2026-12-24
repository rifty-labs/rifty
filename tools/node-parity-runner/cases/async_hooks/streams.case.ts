import type { ParityCase } from '../../src/types.ts';

// What Node's stream code calls after an `await` of its own: generators, stages, operators.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const { once } = require('node:events');
    const { Duplex, Readable, Writable, pipeline } = require('node:stream');
    const { pipeline: piped } = require('node:stream/promises');
    const { text } = require('node:stream/consumers');
    const S = new AsyncLocalStorage();
    let seen;
    const see = (what) => { (seen[what] ??= new Set()).add(S.getStore() ?? '-'); };
    const wait = () => new Promise((r) => setTimeout(r, 1));
    const source = async function* () { try { for (let i = 0; i < 3; i++) { await wait(); see('source'); yield 'x' + i; see('source, resumed'); } } finally { see('source, finally'); } };
    const stage = async function* (from) { for await (const chunk of from) { see('stage'); yield chunk + '!'; } see('stage, end'); };
    const slow = () => new Writable({ objectMode: true, highWaterMark: 1, write(c, _, done) { see('write'); setTimeout(done, 1); } });
    const programs = {
      pipeline: () => piped(source, stage, slow()),
      'pipeline, callback': () => new Promise((r) => pipeline(Readable.from(source()), slow(), () => { see('callback'); r(); })),
      'pipeline into a function': () => piped(source, async (from) => { for await (const _ of from) see('sink'); }),
      'Readable.from': () => new Promise((r) => Readable.from(source()).on('data', () => see('data')).on('end', () => see('end')).on('close', () => { see('close'); r(); })),
      'Readable.from, error': () => new Promise((r) => Readable.from((async function* () { yield 1; throw 1; })()).on('data', () => {}).on('error', () => { see('error'); r(); })),
      operators: () => Readable.from([1, 2, 3]).map(async (x) => { await 1; see('map'); return x; }).filter(() => { see('filter'); return true; }).forEach(() => see('forEach')),
      reduce: () => Readable.from([1, 2, 3]).reduce(() => see('reduce')),
      'Duplex.from': async () => { const d = Duplex.from(stage).on('data', () => see('data')); d.write('a'); d.end('b'); await once(d, 'end'); },
      'break out of a stream': async () => { const from = Readable.from(source()).on('close', () => see('close')); for await (const _ of from) break; await wait(); },
      'left by a label': async () => {
        out: { for await (const _ of Readable.from(source())) break out; }
        see('break');
        next: for (const _ of [1, 2]) { for await (const _ of Readable.from(source())) continue next; }
        see('continue');
      },
      consumers: () => text(Readable.from(source())),
    };
    (async () => {
      for (const [name, program] of Object.entries(programs)) {
        seen = {};
        await Promise.all(['a', 'b', 'c'].map((id) => S.run(id, program)));
        await wait();
        console.log(name + ':', Object.entries(seen).map(([k, v]) => k + '=' + [...v].sort()).sort().join(' | '), S.getStore());
      }
    })();
  `,
};

export default c;
