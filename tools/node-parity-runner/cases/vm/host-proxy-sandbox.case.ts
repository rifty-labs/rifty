import type { ParityCase } from '../../src/types.ts';

/**
 * A strict write to an undeclared name where the sandbox is a `Proxy`, as jest 30's node environment
 * has it: Node takes the name for declared, writes it, and throws where the write left no own property.
 */
export default {
  code: String.raw`
const vm = require('vm');
const show = (name, sandbox, code) => {
  let log = '';
  try { log = String(vm.runInContext(code, vm.createContext(sandbox))) } catch (e) { log = e.name + ': ' + e.message }
  console.log(name, log, Object.keys(sandbox).join());
};
const S = '"use strict"; u = 1; typeof u';
show('plain', {}, S);
show('proxy', new Proxy({}, {}), S);
show('in a function', new Proxy({}, {}), '"use strict"; (() => { u = 1; return u })()');
show('a proxy of a proxy', new Proxy(new Proxy({}, {}), {}), S);
show('behind a prototype', Object.create(new Proxy({}, {})), S);
show('no descriptor', new Proxy({}, { getOwnPropertyDescriptor: () => undefined }), S);
show('set: true, not kept', new Proxy({}, { set: () => true }), S);
show('set: false', new Proxy({}, { set: () => false }), S);
show('read', new Proxy({}, {}), '"use strict"; u');
show('u ||= 1', new Proxy({}, {}), '"use strict"; u ||= 1');
show('sloppy', new Proxy({}, {}), 'u = 1; typeof u');
`,
} satisfies ParityCase;
