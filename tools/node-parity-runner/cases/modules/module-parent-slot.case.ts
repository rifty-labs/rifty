import type { ParityCase } from '../../src/types.ts';

/** `module.parent` is `Module.prototype`'s accessor over the module's own slot, never an own key. */
export default {
  setup: {
    files: {
      'probe.cjs': String.raw`
const M = require('module');
const own = (o) => Object.prototype.hasOwnProperty.call(o, 'parent');
const show = (label, value) => console.log(label, JSON.stringify(value));
show('own', [own(module), Object.getOwnPropertyDescriptor(module, 'parent'), 'parent' in module, module.parent === require.cache[require.resolve('./probe.cjs')].parent]);
const proto = Object.getOwnPropertyDescriptor(M.prototype, 'parent');
show('proto', [typeof proto.get, typeof proto.set, proto.enumerable, proto.configurable]);
const n = new M('/n.js', module);
show('new Module', [Object.getOwnPropertyNames(n), n.parent === module, new M('/m.js').parent]);
const derived = Object.create(module);
show('derived', [derived.parent, own(derived)]);
derived.parent = n;
show('derived assigned', [derived.parent === n, own(derived), module.parent !== n]);
const child = require('./child.cjs');
child.parent = { id: 'fake' };
show('assigned', [child.parent?.id, own(child)]);
show('deleted', [delete child.parent, child.parent?.id, own(child)]);
Object.defineProperty(child, 'parent', { value: 'defined', configurable: true });
show('defined', [child.parent, own(child), delete child.parent, child.parent?.id]);
const other = {};
M.call(other, '/other.js', module);
show('Module.call', [own(other), proto.get.call(other) === module, proto.get.call('x'), proto.get.call(child)?.id]);
`,
      'child.cjs': 'module.exports = module;',
    },
  },
  code: "require('./probe.cjs');",
} satisfies ParityCase;
