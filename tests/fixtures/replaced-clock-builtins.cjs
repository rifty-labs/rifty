// Each builtin while a program's fake clock stands in place of the timers (`timers`), and of
// `queueMicrotask`, `Date` and `performance.now` too (`all`): Node's own modules keep theirs.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const cp = require('node:child_process');
const { Readable, Writable, Transform, pipeline } = require('node:stream');
const zlib = require('node:zlib');
const dns = require('node:dns');
const rl = require('node:readline');
const { Worker } = require('node:worker_threads');
const tp = require('node:timers/promises');
const http = require('node:http');
const real = { setTimeout, clearTimeout, Date, now: Date.now };
const mode = process.argv[2];
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aud-'));
const names = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
  ...(mode === 'all' ? ['queueMicrotask'] : []),
];
const server = http
  .createServer((q, s) => s.end('body'))
  .listen(0, async () => {
    const url = `http://127.0.0.1:${server.address().port}/`;
    for (const where of [globalThis, require('node:timers')])
      for (const n of names) where[n] = () => ({ ref() {}, unref() {} });
    if (mode === 'all') {
      performance.now = () => 0;
      const D = real.Date;
      globalThis.Date = class extends D {
        constructor(...a) {
          super(...(a.length ? a : [0]));
        }
        static now() {
          return 0;
        }
      };
    }
    const t = async (name, f) => {
      let r;
      try {
        r = await Promise.race([f(), new Promise((d) => real.setTimeout(d, 10_000, 'NOTHING'))]);
      } catch (e) {
        r = `threw ${e.code || e.message}`;
      }
      console.log(`${name}: ${r}`);
    };
    const cb = (f) => new Promise((ok, no) => f((e, v) => (e ? no(e) : ok(v))));
    const f = path.join(dir, 'f');
    const fresh = (d) => (Math.abs(+d - real.now()) < 60000 ? 'now' : `epoch ${+d}`);
    await t(
      'createWriteStream',
      () =>
        new Promise((d) =>
          fs
            .createWriteStream(f)
            .on('finish', () => d('finish'))
            .end('hello'),
        ),
    );
    await t('createReadStream', async () => {
      let s = '';
      for await (const c of fs.createReadStream(f)) s += c;
      return s;
    });
    await t('readFile', async () => String(await cb((c) => fs.readFile(f, c))));
    await t('fs.promises', async () => String(await fs.promises.readFile(f)));
    await t('opendir', async () => {
      let n = 0;
      for await (const e of await fs.promises.opendir(dir)) n++;
      return n;
    });
    await t('mtime of a new file', async () => {
      fs.writeFileSync(path.join(dir, 'new'), 'x');
      return fresh(fs.statSync(path.join(dir, 'new')).mtimeMs);
    });
    await t('mtime', async () => {
      fs.writeFileSync(f, 'x');
      return fresh(fs.statSync(f).mtimeMs);
    });
    await t('utimes -1', async () => {
      fs.utimesSync(f, -1, -1);
      return fresh(fs.statSync(f).mtimeMs);
    });
    await t(
      'watch',
      () =>
        new Promise((d) => {
          const w = fs.watch(dir, () => {
            w.close();
            d('event');
          });
          real.setTimeout(() => fs.writeFileSync(path.join(dir, 'g'), '1'), 50);
        }),
    );
    await t(
      'watchFile',
      () =>
        new Promise((d) => {
          fs.watchFile(f, { interval: 30 }, () => {
            fs.unwatchFile(f);
            d('event');
          });
          real.setTimeout(() => fs.writeFileSync(f, 'longer'), 60);
        }),
    );
    await t('stream pipeline', () =>
      cb((c) =>
        pipeline(
          Readable.from(['a', 'b']),
          new Transform({
            transform(x, e, k) {
              k(null, `${String(x)}!`);
            },
          }),
          new Writable({
            write(x, e, k) {
              k();
            },
          }),
          (e) => c(e, 'done'),
        ),
      ),
    );
    await t('gzip', async () =>
      String(await cb((c) => zlib.gzip('zip', (e, b) => (e ? c(e) : zlib.gunzip(b, c))))),
    );
    await t('dns.lookup', () => cb((c) => dns.lookup('localhost', { family: 4 }, c)));
    await t('readline', async () => {
      let n = 0;
      for await (const l of rl.createInterface({ input: Readable.from(['a\nb\n']) })) n++;
      return n;
    });
    await t('exec', async () => {
      const r = await cb((c) => cp.exec('node -e "console.log(5)"', c));
      return String(r).trim();
    });
    await t(
      'exec timeout',
      () =>
        new Promise((d) =>
          cp.exec('node -e "setInterval(()=>{},1000)"', { timeout: 150 }, (e) =>
            d(e && `${e.signal} ${e.killed}`),
          ),
        ),
    );
    await t(
      'fork message',
      () =>
        new Promise((d) => {
          fs.writeFileSync(
            path.join(dir, 'c.cjs'),
            "process.on('message', (m) => { process.send(m + 1); process.disconnect(); })",
          );
          const c = cp.fork(path.join(dir, 'c.cjs'));
          c.on('message', d);
          c.send(1);
        }),
    );
    await t(
      'worker',
      () =>
        new Promise((d) => {
          const w = new Worker(
            "const { parentPort: p } = require('worker_threads'); p.once('message', (m) => p.postMessage(m + 1))",
            { eval: true },
          );
          w.on('message', d);
          w.postMessage(1);
        }),
    );
    await t(
      'timers/promises',
      async () => `${await tp.setTimeout(20, 'slept')} ${await tp.setImmediate('turn')}`,
    );
    // Under `all` Node's own fetch waits for ever: undici asks the global `queueMicrotask`.
    if (mode === 'timers') await t('fetch', async () => (await fetch(url)).text());
    await t('date header', async () => {
      const v = await new Promise((d) =>
        http.get(url, (r) => {
          r.resume();
          d(r.headers.date);
        }),
      );
      return fresh(real.Date.parse(v));
    });
    await t(
      'AbortSignal.timeout',
      () =>
        new Promise((d) => {
          AbortSignal.timeout(30).onabort = () => d('abort');
        }),
    );
    await t('events.once', async () => {
      const { once, EventEmitter } = require('node:events');
      const e = new EventEmitter();
      real.setTimeout(() => e.emit('x', 1), 10);
      return (await once(e, 'x'))[0];
    });
    await t(
      'process.kill self',
      () =>
        new Promise((d) => {
          process.once('SIGUSR2', d);
          process.kill(process.pid, 'SIGUSR2');
        }),
    );
    process.exit();
  });
