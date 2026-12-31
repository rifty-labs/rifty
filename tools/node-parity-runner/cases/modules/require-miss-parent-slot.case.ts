import type { ParityCase } from '../../src/types.ts';

/**
 * A plain `require()` of a miss walks the slot too: an own `parent` the program defines on its module
 * is neither followed nor read. The slot's setter takes no primitive, a symbol included,
 * and throws the realm's own `TypeError`, not one the program put in its place.
 */
export default {
  setup: {
    files: {
      'probe.cjs': String.raw`
const M = require('module');
const base = (s) => String(s).split('/').pop();
const miss = (label) => {
  try { require('unknown-plugin'); } catch (e) { console.log(label, e.code, JSON.stringify(e.requireStack.map(base))); }
};
let reads = 0;
miss('plain');
Object.defineProperty(module, 'parent', { value: undefined, configurable: true });
miss('own undefined');
Object.defineProperty(module, 'parent', { configurable: true, get() { reads++; return { id: 'fake', filename: '/fake.js' }; } });
miss('own getter');
console.log('reads', reads);
delete module.parent;
miss('deleted');
module.parent = new M('/given.js');
miss('assigned');
const { set } = Object.getOwnPropertyDescriptor(M.prototype, 'parent');
for (const value of [Symbol('s'), 'str', 1, null, undefined]) {
  try { set.call(value, module); console.log(typeof value, 'taken'); } catch (e) { console.log(typeof value, e.name); }
}
const RealTypeError = TypeError;
globalThis.TypeError = class Fake extends Error {};
let thrown;
try { set.call(Symbol('s'), module); } catch (e) { thrown = e; } finally { globalThis.TypeError = RealTypeError; }
console.log('replaced TypeError', thrown instanceof RealTypeError);
`,
    },
  },
  code: "require('./probe.cjs');",
} satisfies ParityCase;
