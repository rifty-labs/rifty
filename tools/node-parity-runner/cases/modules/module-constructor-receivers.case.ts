import type { ParityCase } from '../../src/types.ts';

/**
 * `Module` writes its fields in Node's order and way: `exports` is defined on the receiver, the others
 * are assigned, the parent slot comes after `exports`. So `Module.call` throws where Node does, before
 * the receiver has a parent, and an inherited or own `exports` setter is not called.
 */
export default {
  setup: {
    files: {
      'probe.cjs': String.raw`
const M = require('module');
const { get } = Object.getOwnPropertyDescriptor(M.prototype, 'parent');
const fields = ['id', 'path', 'exports', 'filename', 'loaded', 'children'];
const full = () => Object.fromEntries(fields.map((key) => [key, 0]));
let calls = [];
const accessors = (target = {}) => {
  for (const key of fields) Object.defineProperty(target, key, { configurable: true, get() {}, set() { calls.push(key); } });
  return target;
};
const heir = () => Object.create(accessors());
const withExports = (attributes) => Object.defineProperty({}, 'exports', { value: 1, ...attributes });
const parent = new M('/par.js');
const flags = (d) => d && ['writable', 'enumerable', 'configurable'].filter((key) => d[key]).join();
const go = (label, target) => {
  calls = [];
  let made = 'made';
  try { M.call(target, '/z.js', parent); } catch (e) { made = e.name; }
  let stack;
  try { M._resolveFilename('unknown-plugin', target); } catch (e) { stack = e.requireStack.length; }
  const own = Object.getOwnPropertyDescriptor(target, 'exports');
  console.log(label, made, get.call(target) === parent, stack, typeof own?.value, flags(own), calls.join());
};
go('plain', {});
go('null prototype', Object.create(null));
go('function', function () {});
go('accessors', accessors());
go('heir of accessors', heir());
for (const how of ['preventExtensions', 'seal', 'freeze']) {
  go(how + ' empty', Object[how]({}));
  go(how + ' full', Object[how](full()));
  go(how + ' accessors', Object[how](accessors()));
  go(how + ' heir', Object[how](heir()));
}
go('exports non-configurable', withExports({ writable: true }));
go('exports read-only', withExports({ configurable: true }));
class Sub extends M {
  set exports(value) { console.log('Sub setter called'); }
  get exports() { return 'Sub getter'; }
}
console.log('subclass', typeof new Sub('/sub.js', parent).exports);
Object.defineProperty(M.prototype, 'exports', { configurable: true, set() { console.log('prototype setter called'); } });
console.log('prototype setter', typeof new M('/made.js').exports);
delete M.prototype.exports;
const { defineProperty } = Object;
let defined = 0;
Object.defineProperty = function (...args) { defined++; return Reflect.apply(defineProperty, this, args); };
try { new M('/made.js', parent); } finally { Object.defineProperty = defineProperty; }
console.log('replaced Object.defineProperty', defined);
console.log('new Module', JSON.stringify(Object.getOwnPropertyDescriptors(new M('/made.js'))));
`,
    },
  },
  code: "require('./probe.cjs');",
} satisfies ParityCase;
