// Who calls a hook, and the built-ins of its errors, in a program that replaced its own first.
const { registerHooks } = require('node:module');
const own = { Error, TypeError, RangeError, Map, Set, WeakMap };
for (const name of ['Error', 'TypeError', 'RangeError'])
  globalThis[name] = class extends own[name] {};
for (const name of ['Map', 'Set', 'WeakMap'])
  globalThis[name] = class {
    constructor() {
      throw new own.Error(`the program's ${name}`);
    }
  };
const caller = () => {
  const [, , , line] = new own.Error('here').stack.split('\n').slice(1);
  own.Error.prepareStackTrace = (_, sites) => sites;
  const [, , , site] = new own.Error('here').stack;
  own.Error.prepareStackTrace = undefined;
  return [line.trim().split(' ')[1], site.getFunctionName(), site.getFileName(), site.isEval()];
};
const seen = (name, next) =>
  console.log(name, next.name, next.length, Object.hasOwn(next, 'caller'), ...caller());
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === './f.cjs') seen('resolve', next);
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.endsWith('/f.cjs')) {
      seen('load', next);
      return { source: 'x' };
    }
    if (url.endsWith('/c.cjs')) return { format: 'nope', source: '', shortCircuit: true };
    return next(url, context);
  },
});
Object.assign(globalThis, { Map: own.Map, Set: own.Set, WeakMap: own.WeakMap });
const thrown = (name) => (e) => console.log(e.constructor === own[name], e.name, e.code);
try {
  require('./f.cjs');
} catch (e) {
  thrown('TypeError')(e);
}
import('./c.cjs')
  .catch(thrown('RangeError'))
  .then(() => import('http://x/y'))
  .catch(thrown('Error'));
