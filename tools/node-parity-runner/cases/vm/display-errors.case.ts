import type { ParityCase } from '../../src/types.ts';

// `displayErrors: false` runs and leaves a thrown error's stack undecorated (jiti asks for it).
// The runs check the type; `new Script` and `compileFunction` do not read the option.
const code = `
const vm = require('vm');
const show = (name, run) => {
  try { console.log(name, run()); } catch (e) { console.log(name, e.name, e.code, e.message); }
};
const runs = {
  runInThisContext: (options) => vm.runInThisContext('1+1', options),
  runInContext: (options) => vm.runInContext('1+1', vm.createContext({}), options),
  runInNewContext: (options) => vm.runInNewContext('1+1', {}, options),
  'Script#runInThisContext': (options) => new vm.Script('1+1').runInThisContext(options),
  'Script#runInContext': (options) => new vm.Script('1+1').runInContext(vm.createContext({}), options),
  'Script#runInNewContext': (options) => new vm.Script('1+1').runInNewContext({}, options),
};
for (const [name, run] of Object.entries(runs))
  for (const displayErrors of [undefined, false, null, 0, 'x'])
    show(name + ' ' + displayErrors, () => run({ displayErrors }));
for (const displayErrors of [false, true, null, 'x']) {
  show('new Script ' + displayErrors, () => new vm.Script('1+1', { displayErrors }).runInThisContext());
  show('compileFunction ' + displayErrors, () => vm.compileFunction('return 1', [], { displayErrors })());
}
try {
  vm.runInThisContext('\\nthrow new Error("boom")', { filename: '/a.js', lineOffset: 0, displayErrors: false });
} catch (e) {
  const [head, frame] = e.stack.split('\\n');
  console.log(head, frame.includes('/a.js:2:7'));
}
`;

const c: ParityCase = { code };

export default c;
