import type { ParityCase } from '../../src/types.ts';

/** `fs.Stats` is a function, called by packages without `new` (vinyl-fs, so every gulp 5): Node's fields, order and members. */
const c: ParityCase = {
  code: `
    const fs = require('node:fs');
    const told = (name, fn) => { try { console.log(name, fn()); } catch (e) { console.log(name, e.name, e.message); } };
    fs.writeFileSync('f', 'text');
    const real = fs.statSync('f');
    const Stats = fs.Stats.prototype.constructor;
    told('call', () => { const s = Object.create(fs.Stats.prototype); return [Stats.call(s), Object.keys(s).join(), s.mode, s.size]; });
    told('with values', () => {
      const s = {};
      Stats.call(s, 1, 0o100644, 3, 4, 5, 6, 7, 8, 9, 10, 1000.4, 2000.6, 3000, 4000);
      return JSON.stringify(s);
    });
    told('new', () => {
      const s = new Stats(1, 0o40755, 3, 4, 5, 6, 7, 8, 9, 10, 1000.4, 2000.6, 3000, 4000);
      return [s.isDirectory(), s.isFile(), s.isSymbolicLink(), s.atime.getTime(), s.mtime.toISOString(), Object.keys(s).join(), s instanceof fs.Stats];
    });
    told('no mode', () => { const s = new Stats(); return [s.isFile(), s.isDirectory(), String(s.atime)]; });
    told('members', () => [typeof fs.Stats, fs.Stats.name, fs.Stats.length, Stats.name, Stats.length, Object.getPrototypeOf(Stats).name, Object.getPrototypeOf(Stats).length]);
    told('prototype', () => [Object.getOwnPropertyNames(fs.Stats.prototype).join(), Object.getOwnPropertyNames(Object.getPrototypeOf(fs.Stats.prototype)).join()]);
    told('descriptors', () => ['constructor', 'atime', 'isFile'].map((k) => {
      const at = k === 'isFile' ? Object.getPrototypeOf(fs.Stats.prototype) : fs.Stats.prototype;
      const d = Object.getOwnPropertyDescriptor(at, k);
      return [k, d.enumerable, d.writable, d.configurable, typeof d.get].join(':');
    }).join(' '));
    told('of a file', () => [real instanceof fs.Stats, real.constructor === Stats, Object.keys(real).join(), real.isFile(), real.size]);
    told('in', () => { const k = []; for (const n in real) k.push(n); return k.join(); });
    told('subclass', () => { class Mine extends Stats { constructor() { super(1, 0o100600); this.own = 1; } } const m = new Mine(); return [m.isFile(), m instanceof fs.Stats, m.own, Object.keys(m).length]; });
    told('big', () => { const b = fs.statSync('f', { bigint: true }); return [b instanceof fs.Stats, b.constructor.name, Object.keys(b).join(), b.isFile()]; });
    told('patched call', () => {
      const { call } = Function.prototype;
      Function.prototype.call = () => 'patched';
      const [one, big] = [fs.statSync('f'), fs.statSync('f', { bigint: true })];
      Function.prototype.call = call;
      return [one.size, one.isFile(), big.size, big.isFile()];
    });
    told('assigned time', () => { const s = fs.statSync('f'); s.atime = 5; return [s.atime, Object.keys(s).includes('atime')]; });
  `,
};

export default c;
