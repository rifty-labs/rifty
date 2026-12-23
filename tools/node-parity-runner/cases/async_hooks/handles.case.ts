import type { ParityCase } from '../../src/types.ts';

// What outlives one call and calls back for many (Node's handles) does it in the store it was made
// in, not in that of whoever writes to it.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const zlib = require('node:zlib');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore() ?? '-';
    const seen = {};
    const on = (name, stream, events) => { for (const e of events.split(' ')) stream.on(e, () => (seen[name + ' ' + e] ??= new Set()).add(g())); return new Promise((r) => stream.on('close', r)); };
    const own = S.run('own', () => zlib.createGunzip()), broken = S.run('own', () => zlib.createGunzip()), log = zlib.createGzip();
    const over = [on('own', own, 'data end finish close'), on('broken', broken, 'error close'), on('log', log, 'data end finish')];
    S.run('a', () => { log.write('line'); log.flush(() => { (seen.flush ??= new Set()).add(g()); }); own.write(zlib.gzipSync('1')); broken.end('no gzip'); });
    S.run('b', () => { log.end('line'); own.end(zlib.gzipSync('2')); });
    S.run('c', () => zlib.gzip('x', () => { seen.gzip = [g()]; }));
    Promise.all(over).then(() => { for (const [k, v] of Object.entries(seen).sort()) console.log(k, [...v].sort().join()); });
  `,
};

export default c;
