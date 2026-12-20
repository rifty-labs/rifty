/**
 * The value classes whose plain `util.inspect` already prints as Node v24.16.0 (rifty-specific
 * gaps keep their backlog owners: `inspect-default-format-gaps`, `util-surface-completions`).
 * Shared by `inspect-colors` (colours on) and `inspect-colors-off` (colours off: the regression line).
 * Declares `util`, `cwd`, `values` (label → value) and `show` (prints JSON, the cwd as `<cwd>`).
 * The cwd is `node:process`'s: the parity runner's global `process` is the host's.
 */
/** A space, so a `file:` frame holds the cwd only percent-encoded (Node's `pathToFileURL` form). */
export const INSPECT_COLOR_CWD = '/my project';
export const INSPECT_COLOR_VALUES = `
  const util = require('node:util');
  const cwd = require('node:process').cwd();
  const fileCwd = require('node:url').pathToFileURL(cwd).href;
  const show = (label, text) =>
    console.log(label, typeof text === 'string' ? JSON.stringify(text.split(fileCwd).join('<file-cwd>').split(cwd).join('<cwd>')) : typeof text);
  const holes = [1, , 'a'];
  holes.foo = 1;
  holes['a-b'] = 2;
  holes[Symbol('s')] = 3;
  const circular = { n: null };
  circular.self = circular;
  const dated = new Date(0);
  dated.x = 1;
  dated['y-z'] = 2;
  dated[Symbol('k')] = 3;
  const error = new Error('x');
  error.stack = [
    'Error: x',
    '    at f (' + cwd + '/a.js:1:1)',
    '    at g (/x/node_modules/@s/p/i.js:2:2)',
    '    at /y/node_modules/q/node_modules/r/i.js:2:2',
    '    at /z/node_modulesx/q/i.js:2:2',
    '    at node:fs:1:1',
    '    at Object.h (node:fs/promises:1:1)',
    '    at node:nope:1:1',
    '    at k (' + fileCwd + '/m.mjs:1:1)',
    '    at file://' + cwd + '/n.mjs:1:1',
    '    at ' + cwd + '/b.js:1:1',
  ].join('\\n');
  const framed = new Error('m\\n    at notframe');
  framed.stack = 'Error: m\\n    at notframe\\n    at node:fs:1:1';
  const values = {
    string: 'x',
    quoted: "it's",
    number: 1,
    negativeZero: -0,
    nan: NaN,
    bigint: 1n,
    boolean: true,
    undefined: undefined,
    null: null,
    symbol: Symbol('s'),
    function: function f() {},
    regexp: /a+/g,
    date: new Date(0),
    invalidDate: new Date(NaN),
    datedKeys: dated,
    array: [1, 'a', null],
    object: { a: 1, b: 'x', c: { d: [2] } },
    nested: { a: { b: 1 } },
    circular,
    holes,
    map: new Map([[1, 'a']]),
    set: new Set([true]),
    pending: new Promise(() => {}),
    accessors: { get g() { return 1; }, set s(v) {}, get gs() { return 1; }, set gs(v) {} },
    error,
    framed,
    inObject: { error },
    deepMap: [new Map([[{}, []]])],
  };
`;
