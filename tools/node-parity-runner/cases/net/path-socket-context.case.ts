import type { ParityCase } from '../../src/types.ts';

// The store each event of a path socket is heard in: a write's callback, its `'drain'` and `'finish'`
// in the writer's, however late the peer makes room; `'close'` in that of the `connect()` (a server's
// end: none), whoever destroyed it.
export default {
  kind: 'http',
  patchesSharedRealm: true,
  code: `
    const { AsyncLocalStorage } = require('node:async_hooks');
    const net = require('node:net');
    const S = new AsyncLocalStorage();
    const running = setInterval(() => {}, 1000);
    const some = Buffer.alloc(500000);
    const later = (run) => setTimeout(run, 20);
    const programs = {
      'a peer that reads late': (s, c) => {
        c.pause();
        S.run('writer', () => {
          s.write(some, () => s.seen('first'));
          s.once('drain', () => S.run('ender', () => s.end()));
        });
        S.run('second', () => s.write('x', () => s.seen('second')));
        later(() => S.run('reader', () => c.resume()));
      },
      'destroyed': (s) => S.run('killer', () => s.destroy()),
      'destroyed with an error': (s) => S.run('killer', () => s.destroy(new Error('x'))),
      'destroyed with a write under way': (s, c) => {
        c.pause();
        S.run('writer', () => s.write(some, (e) => s.seen('write ' + e.code)));
        later(() => S.run('killer', () => { s.destroy(); later(() => c.destroy()); }));
      },
      'timed out': (s) => S.run('setter', () => s.setTimeout(20, () => s.destroy())),
      'timed out after another wrote': (s, c) => {
        S.run('setter', () => s.setTimeout(20, () => s.destroy()));
        S.run('server setter', () => c.setTimeout(10, () => {}));
        S.run('writer', () => { s.write('x'); c.write('x'); });
      },
      // A timer that fired is a new one, of whoever starts it again.
      'timed out twice': (s) => {
        let times = 0;
        s.on('timeout', () => {
          s.seen('timeout ' + ++times);
          if (times > 1) s.destroy();
          else later(() => S.run('writer', () => s.write('')));
        });
        S.run('setter', () => s.setTimeout(30));
      },
      'timed out by a call inside the call': (s) => {
        s.on('newListener', (name) => name === 'timeout' && S.run('inner', () => s.setTimeout(20)));
        S.run('setter', () => s.setTimeout(60, () => s.destroy()));
      },
      // Jest's legacy ones have no refresh().
      'its timer a fake of the program': (s) => {
        const { setTimeout } = globalThis;
        globalThis.setTimeout = () => ({ unref() { return this; } });
        s.setTimeout(5000);
        globalThis.setTimeout = setTimeout;
        S.run('writer', () => s.write('x', () => { s.seen('write'); s.setTimeout(0); s.destroy(); }));
      },
      'timed out under a write that got on': (s, c) => {
        c.on('data', () => c.bytesRead > 125000 && c.pause());
        S.run('setter', () => s.setTimeout(100, () => { s.destroy(); c.destroy(); }));
        S.run('writer', () => s.write(Buffer.alloc(1000000), () => s.seen('write')));
      },
      'its server destroys it': (s, c) => S.run('killer', () => c.destroy()),
    };
    (async () => {
      for (const [name, program] of Object.entries(programs)) {
        const seen = new Set();
        const watch = (socket, tag) => {
          socket.seen = (what) => seen.add(tag + what + ' ' + S.getStore());
          for (const e of ['connect', 'data', 'drain', 'end', 'error', 'finish', 'timeout', 'close'])
            socket.on(e, () => socket.seen(e));
          return new Promise((closed) => socket.on('close', closed));
        };
        let accepted;
        const got = new Promise((done) => { accepted = done; });
        const server = net.createServer((c) => accepted(c));
        await new Promise((done) => S.run('listener', () => server.listen('./context.sock', done)));
        const s = S.run('connect', () => net.connect('./context.sock'));
        const ends = [watch(s, '')];
        const c = await got;
        ends.push(watch(c, 'server '));
        if (s.connecting) await new Promise((done) => s.once('connect', done));
        S.exit(() => program(s, c));
        await Promise.all(ends);
        await new Promise((done) => server.close(done));
        console.log(name + ': ' + [...seen].sort().join(', '));
      }
      clearInterval(running);
    })();
  `,
} satisfies ParityCase;
