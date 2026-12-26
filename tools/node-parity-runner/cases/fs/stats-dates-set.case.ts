import type { ParityCase } from '../../src/types.ts';

// The fields, and who holds what. vinyl-fs writes the dates of a `Stats` it was given (`file.stat.mtime = …`).
const c: ParityCase = {
  setup: { files: { 'f.txt': 'x' } },
  code: `
    const fs = require('node:fs');
    const names = ['atime', 'mtime', 'ctime', 'birthtime'];
    for (const options of [{}, { bigint: true }]) {
      const stat = fs.statSync('f.txt', options);
      const base = Object.getPrototypeOf(Object.getPrototypeOf(stat));
      console.log(Object.keys(stat).join(), Object.getOwnPropertyNames(base).join());
      console.log(names.map((name) => Object.keys(stat).includes(name) + ' ' + (name in stat)).join());
      const shape = (holder) => JSON.stringify(names.map((name) => {
        const d = Object.getOwnPropertyDescriptor(holder, name);
        return d && [typeof d.get, typeof d.set, 'value' in d, d.writable, d.enumerable, d.configurable];
      }));
      console.log(shape(stat), shape(Object.getPrototypeOf(stat)));
      for (const name of names) {
        console.log(stat[name] instanceof Date, stat[name] === stat[name], +stat[name] === Math.round(Number(stat[name + 'Ms'])));
        stat[name] = new Date(5);
        console.log(+stat[name], Number(stat[name + 'Ms']) === 5);
      }
      const other = fs.statSync('f.txt', options);
      if (!options.bigint) { other.atimeMs = 1234.8; console.log(+other.atime); }
      other.mtime = 'text';
      console.log(other.mtime, shape(other), other.isFile(), fs.statSync('f.txt', options).mtime instanceof Date);
    }
  `,
};
export default c;
