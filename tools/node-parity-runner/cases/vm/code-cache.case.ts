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
      .map(([name, d]) => [name, Buffer.isBuffer(d.value) ? 'bytes' : typeof d.value === 'boolean' ? d.value : 'a wrong ' + typeof d.value, d.writable, d.enumerable, d.configurable].join(' '))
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
    const parsingContext = vm.createContext({});
    for (const [form, options] of Object.entries(forms)) {
      row('Script ' + form, () => { const s = new vm.Script(source(), options); return told(s) + ' runs ' + (s.runInThisContext() === n); });
      row('compileFunction ' + form, () => { const f = vm.compileFunction('return ' + source(), [], options); return told(f) + ' runs ' + (f() === n); });
      row('compileFunction in a context ' + form, () => { const f = vm.compileFunction('return ' + source(), [], { ...options, parsingContext }); return told(f) + ' runs ' + (f() === n); });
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
    // Every option a getter: each entry reads which, in what order, how many times; then one of them wrong.
    const reads = [];
    const read = (values) => Object.defineProperties({}, Object.fromEntries(Object.entries(values).map(([name, value]) =>
      [name, { get() { reads.push(name); return value; } }])));
    const every = { importModuleDynamically: undefined, produceCachedData: true, cachedData: junk, contextExtensions: undefined,
      parsingContext: undefined, columnOffset: 0, lineOffset: 0, filename: 'a.js' };
    const entries = {
      Script: (options) => new vm.Script(source(), options),
      compileFunction: (options) => vm.compileFunction(source(), [], options),
    };
    for (const [entry, make] of Object.entries(entries)) {
      for (const wrong of [undefined, 'filename', 'lineOffset', 'columnOffset', 'cachedData', 'produceCachedData']) {
        row(entry + ' wrong ' + wrong, () => told(make(read(wrong ? { ...every, [wrong]: null } : every))));
        console.log(' reads', reads.splice(0).join(' '));
      }
      row(entry + ' a throwing getter', () => make({ filename: 5, get produceCachedData() { throw new Error('read'); } }));
      let n = 0;
      row(entry + ' another value at a second read', () => told(make({ get cachedData() { return ++n === 1 ? junk : undefined; } })) + ' ' + n);
    }
    row('options of a run', () => new vm.Script('8', { timeout: 'x', breakOnSigint: 5, displayErrors: 5, microtaskMode: 5, contextExtensions: [{}] }).runInThisContext());
    row('the text before the options', () => new vm.Script(Symbol(), { cachedData: 5 }));
    row('the text before no options', () => new vm.Script({ toString() { throw new Error('text'); } }, 5));
    class Got extends vm.Script { get cachedDataRejected() { return 'mine'; } }
    row('a getter of a subclass', () => { const s = new Got(source(), { cachedData: junk }); return told(s) + ' ' + s.cachedDataRejected; });
    class Set extends vm.Script { set cachedDataRejected(value) { console.log('set', value); } }
    row('a setter of a subclass', () => told(new Set(source(), { cachedData: junk })));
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
