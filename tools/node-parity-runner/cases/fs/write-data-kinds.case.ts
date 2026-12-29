import type { ParityCase } from '../../src/types.ts';

/**
 * `data` that is neither a string nor a view, on every write entry: refused before the file is opened,
 * so what was in it stays; `fs.promises` takes what can be iterated, a stream too.
 */
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    const { Readable } = require('node:stream');
    const kinds = {
      number: () => 123,
      null: () => null,
      undefined: () => undefined,
      boolean: () => true,
      'plain object': () => ({}),
      'array-like': () => ({ length: 2, 0: 65, 1: 66 }),
      'own toString': () => ({ toString: () => 'text' }),
      Date: () => new Date(0),
      function: () => () => 'x',
      promise: () => Promise.resolve('late'),
      ArrayBuffer: () => new ArrayBuffer(3),
      'proxy of a view': () => new Proxy(new Uint8Array([65, 66]), {}),
      '[]': () => [],
      '[1, 2]': () => [1, 2],
      "['a', 'b']": () => ['a', 'b'],
      'new String': () => new String('st'),
      Set: () => new Set(['s', new Uint8Array([33])]),
      generator: () => (function* () { yield 'g'; yield Buffer.from('h'); })(),
      'async generator': () => (async function* () { yield 'i'; yield 'j'; })(),
      Readable: () => Readable.from(['k', 'l']),
      'throws midway': () => (function* () { yield 'm'; throw new RangeError('midway'); })(),
      'views whose fields say another thing': () => [
        Object.defineProperty(new Uint8Array([65, 66]), 'byteOffset', { value: 1 }),
        Object.defineProperty(new Uint8Array([67, 68]), 'buffer', { value: new ArrayBuffer(2) }),
      ],
      'a detached view between others': () => {
        const gone = new Uint8Array(2);
        structuredClone(gone.buffer, { transfer: [gone.buffer] });
        return ['x', gone, 'y'];
      },
      view: () => new Uint16Array([0x4241]),
    };
    const fd = (use) => (p, data, done) => {
      const fd = fs.openSync(p, 'r+');
      let out;
      try { out = use(fd, data, done); } finally { if (!done) fs.closeSync(fd); }
      return out;
    };
    const handle = (use) => async (p, data) => {
      const h = await fs.promises.open(p, 'r+');
      try { return await use(h, data); } finally { await h.close(); }
    };
    const sync = {
      writeFileSync: (p, d) => fs.writeFileSync(p, d),
      'writeFileSync r+': (p, d) => fs.writeFileSync(p, d, { flag: 'r+' }),
      appendFileSync: (p, d) => fs.appendFileSync(p, d),
      'writeFileSync fd': fd((fd, d) => fs.writeFileSync(fd, d)),
      writeSync: fd((fd, d) => fs.writeSync(fd, d)),
    };
    const callback = {
      writeFile: (p, d, done) => fs.writeFile(p, d, done),
      appendFile: (p, d, done) => fs.appendFile(p, d, done),
      write: fd((fd, d, done) => fs.write(fd, d, done)),
    };
    const promise = {
      'promises.writeFile': (p, d) => fs.promises.writeFile(p, d),
      'promises.writeFile latin1': (p, d) => fs.promises.writeFile(p, d, 'latin1'),
      'promises.appendFile': (p, d) => fs.promises.appendFile(p, d),
      'handle.writeFile': handle((h, d) => h.writeFile(d)),
      'handle.appendFile': handle((h, d) => h.appendFile(d)),
      'handle.write': handle(async (h, d) => (await h.write(d)).bytesWritten),
    };
    const told = (e) => e.name + ' ' + e.code + ' ' + e.message;
    let n = 0;
    const row = async (entry, kind, run) => {
      const old = 'old' + n++;
      const fresh = 'new' + n;
      fs.writeFileSync(old, 'mine');
      const out = [];
      for (const p of /fd|Sync r|handle|write$|writeSync/.test(entry) ? [old] : [old, fresh]) {
        out.push(await run(p).then((v) => 'ok ' + v, told));
        out.push(fs.existsSync(p) ? JSON.stringify(fs.readFileSync(p, 'latin1')) : 'no file');
      }
      console.log(entry, '|', kind, '|', out.join(' | '));
    };
    (async () => {
      for (const [kind, make] of Object.entries(kinds)) {
        for (const [entry, use] of Object.entries(sync)) await row(entry, kind, async (p) => use(p, make()));
        for (const [entry, use] of Object.entries(callback))
          await row(entry, kind, (p) => new Promise((resolve, reject) => {
            try { use(p, make(), (e, v) => (e ? reject(e) : resolve(v))); }
            catch (e) { e.message += ' (thrown)'; reject(e); }
          }));
        for (const [entry, use] of Object.entries(promise)) await row(entry, kind, (p) => use(p, make()));
      }
      for (const d of [null, 1])
        for (const write of [fs.writeFileSync, fs.appendFileSync])
          try { write('', d); console.log('no path', d, 'ok'); } catch (e) { console.log('no path', d, told(e)); }
      const stopped = AbortSignal.abort();
      for (const d of [5, 'x', ['x']])
        await row('promises.writeFile aborted', String(d), (p) => fs.promises.writeFile(p, d, { signal: stopped }));
      const c = new AbortController();
      const some = (function* () { yield 'one'; c.abort(); yield 'two'; })();
      await row('promises.writeFile aborted midway', 'generator', (p) => fs.promises.writeFile(p, some, { signal: c.signal }));
    })();
  `,
};

export default c;
