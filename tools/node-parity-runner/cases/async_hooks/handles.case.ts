import type { ParityCase } from '../../src/types.ts';

// What outlives one call and calls back for many (Node's handles) does it in the store it was made
// in, not in that of whoever writes to it.
const c: ParityCase = {
  patchesSharedRealm: true,
  drainCapMs: 30_000,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const zlib = require('node:zlib');
    const fs = require('node:fs');
    const S = new AsyncLocalStorage();
    const g = () => S.getStore() ?? '-';
    const seen = {};
    const on = (name, stream, events) => { for (const e of events.split(' ')) stream.on(e, () => (seen[name + ' ' + e] ??= new Set()).add(g())); return new Promise((r) => stream.on('close', r)); };
    const own = S.run('own', () => zlib.createGunzip()), broken = S.run('own', () => zlib.createGunzip()), log = zlib.createGzip();
    const over = [on('own', own, 'data end finish close'), on('broken', broken, 'error close'), on('log', log, 'data end finish')];
    S.run('a', () => { log.write('line'); log.flush(() => { (seen.flush ??= new Set()).add(g()); }); own.write(zlib.gzipSync('1')); broken.end('no gzip'); });
    S.run('b', () => { log.end('line'); own.end(zlib.gzipSync('2')); });
    S.run('c', () => zlib.gzip('x', () => { seen.gzip = [g()]; }));
    const process = require('node:process');
    for (const [signal, owner] of [['SIGUSR2', 'one'], ['SIGHUP', undefined]]) {
      const listen = () => { over.push(new Promise((r) => process.on(signal, async () => { const now = g(); await 1; (seen[signal] ??= new Set()).add(now + g()); r(); }))); };
      if (owner) S.run(owner, listen); else listen();
      S.run('sender', () => process.kill(process.pid, signal));
    }
    const io = () => {}; S.run('gone', () => process.on('SIGIO', io));
    over.push(new Promise((r) => S.run('two', () => process.on('SIGPOLL', () => { seen.SIGPOLL = [g()]; r(); }))));
    process.off('SIGIO', io); process.kill(process.pid, 'SIGPOLL');
    for (const name of ['w1', 'w2']) fs.writeFileSync(name, '');
    fs.mkdirSync('w3');
    const watch = (owner, name) => S.run(owner, () => { const w = fs.watch(name, () => { (seen['watch ' + name] ??= new Set()).add(g()); }); over.push(new Promise((r) => w.on('change', () => setTimeout(() => { w.close(); r(); }, 1)))); return w; });
    S.run('gone', () => fs.watch('w1', () => {})).close();
    watch('one', 'w1'); watch('two', 'w2'); watch('three', 'w3');
    setTimeout(() => S.run('writer', () => { fs.writeFileSync('w1', '1'); fs.writeFileSync('w2', '1'); fs.writeFileSync('w3/x', '1'); }), 20);
    Promise.all(over).then(() => { for (const [k, v] of Object.entries(seen).sort()) console.log(k, [...v].sort().join()); });
  `,
};

export default c;
