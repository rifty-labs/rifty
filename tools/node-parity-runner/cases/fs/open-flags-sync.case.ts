import type { ParityCase } from '../../src/types.ts';

/** `rs` (pdf.js serves every file so), `rs+`, `as`, `as+` and `O_SYNC`: read and written as without it. */
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    fs.writeFileSync('f', 'text');
    const { O_RDONLY, O_SYNC, O_DSYNC } = fs.constants;
    (async () => {
      for (const flag of ['rs', 'sr', O_RDONLY | O_SYNC, O_RDONLY | O_DSYNC]) {
        const fd = fs.openSync('f', flag);
        console.log(flag, fs.readFileSync(fd, 'utf8'));
        try { fs.writeSync(fd, 'x'); } catch (e) { console.log(e.code, e.syscall); }
        fs.closeSync(fd);
        console.log(fs.readFileSync('f', { flag, encoding: 'utf8' }), await fs.promises.readFile('f', { flag, encoding: 'utf8' }));
        const parts = [];
        for await (const part of fs.createReadStream('f', { flags: flag, start: 1 })) parts.push(String(part));
        console.log(parts);
        try { fs.openSync('none', flag); } catch (e) { console.log(e.code, e.message); }
      }
      const { O_RDWR, O_WRONLY, O_CREAT, O_TRUNC } = fs.constants;
      for (const flag of ['rs+', 'sr+', 'as', 'sa', 'as+', 'sa+', O_RDWR | O_SYNC, O_WRONLY | O_CREAT | O_TRUNC | O_DSYNC]) {
        const p = 'g' + flag;
        fs.writeFileSync(p, 'before');
        const fd = fs.openSync(p, flag);
        console.log(flag, fs.writeSync(fd, 'AB'), fs.writevSync(fd, [Buffer.from('C'), Buffer.from('D')]), fs.writeSync(fd, 'z', 0));
        try { console.log(fs.readSync(fd, Buffer.alloc(9), 0, 9, 0)); } catch (e) { console.log(e.code); }
        fs.closeSync(fd);
        console.log(fs.readFileSync(p, 'utf8'));
        fs.writeFileSync(p, 'one', { flag });
        await fs.promises.writeFile(p, 'two', { flag });
        await new Promise((r) => fs.appendFile(p, 'three', { flag }, r));
        console.log(fs.readFileSync(p, 'utf8'));
        const stream = fs.createWriteStream(p, { flags: flag });
        stream.write('four ');
        await new Promise((r) => stream.end('five', r));
        console.log(fs.readFileSync(p, 'utf8'));
      }
      fs.writeFileSync('new', 'made', { flag: 'as', mode: 0o640 });
      console.log(fs.readFileSync('new', 'utf8'), (fs.statSync('new').mode & 0o777).toString(8));
      for (const flag of ['rs+', 'sr'])
        try { fs.writeFileSync('none', 'x', { flag }); } catch (e) { console.log(e.code, e.syscall, e.path); }
      try { fs.writeFileSync('new', 'x', { flag: 'rs' }); } catch (e) { console.log(e.code, e.syscall); }
    })();
  `,
};

export default c;
