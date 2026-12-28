import type { ParityCase } from '../../src/types.ts';

/**
 * `cachedData` and `produceCachedData` of `vm.Script` and `vm.compileFunction`: which fields come out, a
 * foreign cache refused as V8 does, the arguments' checks. Declared: rifty produces no cache.
 */
const c: ParityCase = {
  code: `
    const vm = require('node:vm');
    const row = (label, f) => {
      try { console.log(label, f()); } catch (e) { console.log(label, e.name, e.code, e.message); }
    };
    const names = ['cachedData', 'cachedDataProduced', 'cachedDataRejected'];
    const told = (target) => Object.entries(Object.getOwnPropertyDescriptors(target))
      .filter(([name]) => names.includes(name))
      .map(([name, d]) => [name, typeof d.value === 'boolean' ? d.value : Buffer.isBuffer(d.value) && 'bytes', d.writable, d.enumerable, d.configurable].join(' '))
      .join(', ') || 'none';
    let n = 0;
    const source = () => (n += 1) + ' + 0'; // V8 keeps a text it has compiled and reads no cache for it
    const junk = Buffer.from('not a cache');
    const forms = {
      nothing: {},
      'asked not to': { produceCachedData: false },
      undefined: { cachedData: undefined, produceCachedData: undefined },
      produce: { produceCachedData: true },
      junk: { cachedData: junk },
      'an empty cache': { cachedData: new Uint8Array() },
      'a DataView': { cachedData: new DataView(new ArrayBuffer(8)) },
      both: { cachedData: junk, produceCachedData: true },
    };
    for (const [form, options] of Object.entries(forms)) {
      row('Script ' + form, () => { const s = new vm.Script(source(), options); return told(s) + ' runs ' + (s.runInThisContext() === n); });
      row('compileFunction ' + form, () => { const f = vm.compileFunction('return ' + source(), [], options); return told(f) + ' runs ' + (f() === n); });
      row('runInThisContext ' + form, () => vm.runInThisContext(source(), options) === n);
      row('runInNewContext ' + form, () => vm.runInNewContext(source(), {}, options) === n);
    }
    for (const value of [null, 5, 'text', [], {}, new ArrayBuffer(8)]) {
      row('Script takes', () => new vm.Script('1', { cachedData: value }));
      row('compileFunction takes', () => vm.compileFunction('1', [], { cachedData: value }));
      row('runInThisContext takes', () => vm.runInThisContext('1', { cachedData: value }));
    }
    row('the offset first', () => new vm.Script('1', { columnOffset: 'a', cachedData: 5, produceCachedData: 1 }));
    row('then the cache', () => new vm.Script('1', { cachedData: 5, produceCachedData: 1, importModuleDynamically: 5 }));
    row('a syntax error', () => new vm.Script('1 +', { cachedData: junk, produceCachedData: true }));
  `,
  nodeDeclared: (stdout) =>
    stdout
      .replaceAll(
        'cachedData bytes true true true, cachedDataProduced true',
        'cachedDataProduced false',
      )
      .replaceAll(
        'cachedDataProduced true true true true, cachedData bytes true true true',
        'cachedDataProduced false true true true',
      ),
};

export default c;
