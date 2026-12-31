import type { ParityCase } from '../../src/types.ts';

/**
 * `Module._resolveFilename(request, parent)` of a miss: `Require stack` walks the parent a module was
 * made with or given through `parent`'s setter, never a property of the program's object — not one it
 * inherits from a module, defines itself, or a getter.
 */
const adapter = String.raw`
const M = require('module');
const log = [];
const base = (s) => (typeof s === 'string' ? s.split('/').pop() : String(s));
const resolve = (label, parent) => {
  log.length = 0;
  let out;
  try { M._resolveFilename('unknown-plugin', parent); out = 'no throw'; }
  catch (e) { out = [e.name, e.code ?? e.message, Array.isArray(e.requireStack) ? e.requireStack.map(base) : String(e.requireStack), e.message.split('\n').slice(1).map(base)]; }
  console.log(label, JSON.stringify(out), JSON.stringify(log));
};
const getter = (obj, key, value) => Object.defineProperty(obj, key, { configurable: true, enumerable: true, get() { log.push(key); return value; } });
const traced = (target) => new Proxy(target, {
  get(t, k, r) { log.push('get:' + String(k)); return Reflect.get(t, k, r); },
  has(t, k) { log.push('has:' + String(k)); return Reflect.has(t, k); },
  getOwnPropertyDescriptor(t, k) { log.push('gopd:' + String(k)); return Reflect.getOwnPropertyDescriptor(t, k); },
  getPrototypeOf(t) { log.push('proto'); return Reflect.getPrototypeOf(t); },
});
const virtual = () => { const p = Object.create(module); p.filename = __dirname + '/virtual.cjs'; p.id = p.filename; return p; };
exports.all = () => {
  resolve('real', module);
  resolve('create', virtual());
  { const p = virtual(); p.parent = module; resolve('create assigned', p); }
  { const p = virtual(); Object.defineProperty(p, 'parent', { value: module, writable: true, configurable: true }); resolve('create defined', p); }
  { const p = Object.create(module); getter(p, 'filename', __dirname + '/virtual.cjs'); getter(p, 'paths', []); resolve('create getters', p); }
  { const p = Object.create(M.prototype); p.filename = __dirname + '/proto.cjs'; p.parent = module; resolve('proto setter', p); }
  { const p = Object.create(M.prototype); p.filename = __dirname + '/proto.cjs'; resolve('proto bare', p); }
  resolve('new Module', new M(__dirname + '/new.cjs', module));
  resolve('id paths', { id: 'x', paths: [] });
  resolve('filename', { filename: __dirname + '/f.cjs' });
  resolve('own parent', { id: 'x', filename: __dirname + '/o.cjs', paths: [], parent: module, _compile() {} });
  for (const value of [null, undefined, 'str', 42]) resolve(String(value), value);
  { const a = { id: 'a', _compile() {} }, b = { id: 'b', _compile() {} }; a.parent = b; b.parent = a; resolve('cycle', a); }
  { let reads = 0; const stand = { id: 'stand', _compile() {}, get parent() { log.push('parent'); if (++reads >= 4) throw new Error('guard after 4 reads'); return stand; } }; resolve('self', stand); }
  resolve('throwing getter', { id: 't', _compile() {}, get parent() { log.push('parent'); throw new Error('parent read'); } });
  { const p = { _compile() {} }; getter(p, 'filename', ''); getter(p, 'id', 'idx'); getter(p, 'paths', []); getter(p, 'parent', module); resolve('counted', p); }
  { const r = new M(__dirname + '/r.cjs', module); r.filename = r.id; r.parent = { id: 'fake', filename: '/fake.cjs', parent: module }; resolve('reassigned', r); }
  resolve('proxy', traced({ id: 'p', filename: __dirname + '/p.cjs', paths: [], _compile() {}, parent: module }));
};
`;

export default {
  setup: {
    files: { 'adapter.cjs': adapter, 'cli.cjs': "module.exports = require('./adapter.cjs');" },
  },
  code: "require('./cli.cjs').all();",
} satisfies ParityCase;
