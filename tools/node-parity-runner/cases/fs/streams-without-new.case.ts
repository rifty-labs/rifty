import type { ParityCase } from '../../src/types.ts';

/** `fs`'s constructors called as functions, `apply`d to another object as graceful-fs does (gulp, jest, npm). */
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    fs.writeFileSync('f', 'text');
    const told = (name, fn) => { try { const v = fn(); console.log(name, v); return v; } catch (e) { console.log(name, e.name, e.code, e.message); } };
    for (const name of ['ReadStream', 'WriteStream', 'FileReadStream', 'FileWriteStream', 'Dirent', 'Dir', 'Utf8Stream'])
      told(name, () => [typeof fs[name], fs[name].name, fs[name].length, Object.keys(fs[name]).join()].join('|'));
    const text = async (stream) => { let all = ''; for await (const part of stream) all += part; return all; };
    const closed = (stream) => new Promise((r) => stream.on('close', r));
    (async () => {
      for (const name of ['ReadStream', 'FileReadStream']) {
        const Base = fs[name];
        const plain = Base('f', { encoding: 'utf8' });
        console.log(name, plain instanceof fs.ReadStream, plain.path, await text(plain));
        function Mine(path, options) {
          if (this instanceof Mine) return Base.apply(this, arguments), this;
          return Mine.apply(Object.create(Mine.prototype), arguments);
        }
        Mine.prototype = Object.create(Base.prototype);
        Mine.prototype.open = function () {
          fs.open(this.path, this.flags, this.mode, (err, fd) => {
            if (err) return this.destroy(err);
            this.fd = fd; this.emit('open', fd); this.read();
          });
        };
        for (const made of [new Mine('f'), Mine('f')])
          console.log('applied', made instanceof Mine, made instanceof Base, made.flags, await text(made));
        Object.setPrototypeOf(Mine, Base);
        console.log('kept', await text(new Mine('f', { start: 1, end: 2 })));
      }
      for (const name of ['WriteStream', 'FileWriteStream']) {
        const Base = fs[name];
        const plain = Base('w' + name);
        plain.end('plain');
        await closed(plain);
        function Mine(path, options) {
          if (this instanceof Mine) return Base.apply(this, arguments), this;
          return Mine.apply(Object.create(Mine.prototype), arguments);
        }
        Mine.prototype = Object.create(Base.prototype);
        const made = Mine('m' + name, { flags: 'a' });
        made.write('one ');
        made.end('two');
        await closed(made);
        console.log(name, plain instanceof fs.WriteStream, made instanceof Mine, fs.readFileSync('w' + name, 'utf8'), fs.readFileSync('m' + name, 'utf8'), made.bytesWritten);
      }
      told('Dirent()', () => fs.Dirent('a', 1, 'b'));
      told('new Dirent', () => { const d = new fs.Dirent('a', fs.constants.UV_DIRENT_DIR, 'b'); return [d.name, d.parentPath, d.isDirectory(), d.isFile()]; });
    })();
  `,
};

export default c;
