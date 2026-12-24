import type { ParityCase } from '../../src/types.ts';

/** `displayErrors` as every entry takes it (its stack decoration: `quickjs-errors` and compat). */
export default {
  code: `
const vm = require('node:vm');
const show = (name, run) => { try { console.log(name, run()); } catch (e) { console.log(name, e.name, e.code, e.message); } };
for (const displayErrors of [true, false, undefined, null, 1, 'x']) {
  const options = { filename: 'a.js', displayErrors };
  show('runInThisContext', () => vm.runInThisContext('1 + 1', options));
  show('runInNewContext', () => vm.runInNewContext('1 + 1', {}, options));
  show('runInContext', () => vm.runInContext('1 + 1', vm.createContext({}), options));
  show('Script', () => new vm.Script('1 + 1', options).constructor.name);
  const script = new vm.Script('1 + 1');
  show('script.runInThisContext', () => script.runInThisContext({ displayErrors }));
  show('script.runInNewContext', () => script.runInNewContext({}, { displayErrors }));
  show('script.runInContext', () => script.runInContext(vm.createContext({}), { displayErrors }));
  show('compileFunction', () => vm.compileFunction('return a', ['a'], { displayErrors })(3));
}
show('thrown', () => vm.runInThisContext('throw new RangeError("boom")', { filename: 'a.js', displayErrors: false }));
show('syntax', () => vm.runInThisContext('a b', { filename: 'a.js', displayErrors: false }));
`,
} satisfies ParityCase;
