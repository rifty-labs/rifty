import type { ParityCase } from '../../src/types.ts';

/**
 * `util.inspect` rows declared to differ from Node v24.16.0 (compat process.md "`util.inspect`"):
 * what only V8 or Node's own module list can answer. Each `nodeDeclared` rewrites Node's line to
 * rifty's; a fix turns the row red.
 */
const internalFrame = '    at Object.h (node:internal/modules/cjs/loader:1:1)';
const c: ParityCase = {
  cwd: '/my project',
  code: `
    const util = require('node:util');
    const show = (label, value, options) => console.log(label, JSON.stringify(util.inspect(value, options)));
    // Node greys every BuiltinModule id, internal/* included; rifty's registry has no internal ids.
    const internal = new Error('x');
    internal.stack = 'Error: x\\n${internalFrame}';
    show('internal-frame', internal, { colors: true });
    // A promise's state, an iterator's and a weak collection's items: no JS reads them.
    show('pending', new Promise(() => {}));
    show('pending-colors', { p: new Promise(() => {}) }, { colors: true });
    show('fulfilled', Object.assign(Promise.resolve(4), { k: 1 }));
    show('map-iterator', new Map([[1, 2]]).entries());
    show('set-iterator', [new Set([5]).values()]);
    // V8 names an object with no reachable constructor by the class that made it.
    show('cut-chain', Object.setPrototypeOf(new (class A {})(), Object.create(null)));
    show('weak-hidden', new WeakSet([globalThis]), { showHidden: true, depth: -1 });
  `,
  nodeDeclared: (stdout) =>
    stdout
      .replace(`\\u001b[90m${internalFrame}\\u001b[39m`, internalFrame)
      .replace('A <[Object: null', 'Object <[Object: null')
      .replaceAll('<pending>', '<state unknown>')
      .replace('Promise { 4, k: 1 }', 'Promise { <state unknown>, k: 1 }')
      .replace('[Map Entries] { [ 1, 2 ] }', '[Map Iterator] { <items unknown> }')
      .replace('[Set Iterator] { 5 }', '[Set Iterator] { <items unknown> }'),
};

export default c;
