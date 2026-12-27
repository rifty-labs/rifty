import type { ParityCase } from '../../src/types.ts';

/** Members of `node:util` rifty keeps in the file their first use reads: what a program sees before and after it. */
export default {
  kind: 'cjs',
  code: `
const util = require('node:util');
console.log(new util.MIMEType('a/b').params.constructor === util.MIMEParams);
const shape = (f) => [typeof f, f.name, f.length, Object.keys(f)].join(' ');
for (const name of ['getSystemErrorName', 'getSystemErrorMessage', 'getSystemErrorMap', 'diff', 'MIMEType', 'MIMEParams', 'toUSVString', '_extend', 'isArray'])
  console.log(name, shape(util[name]), JSON.stringify(Object.getOwnPropertyDescriptor(util, name)));
const attempt = (run) => {
  try {
    return run();
  } catch (error) {
    return [error.name, error.code, error.message].join(' | ');
  }
};
for (const value of [-2, -13, -104, -4095, -9999, -1.5, 0, 1, 2 ** 40, '-2', null])
  console.log(value, attempt(() => util.getSystemErrorName(value)), attempt(() => util.getSystemErrorMessage(value)));
const all = util.getSystemErrorMap();
console.log(all.size, all.get(-2), all === util.getSystemErrorMap());
for (const [number, entry] of all) console.log(number, entry.join(' '));
const type = new util.MIMEType('Text/HTML; Charset="utf-8";q=1');
console.log(String(type), type.type, type.subtype, type.essence, type.params.get('charset'), JSON.stringify(type));
type.params.set('a', 'b c');
type.type = 'application';
console.log(String(type), [...type.params.keys()], type.params instanceof util.MIMEParams, type instanceof util.MIMEType);
console.log(type.constructor === util.MIMEType, Object.prototype.toString.call(type), util.inspect(type));
for (const text of ['', 'x', 'a/', '/b', 'a b/c']) console.log(attempt(() => new util.MIMEType(text)));
console.log(attempt(() => util.MIMEType('a/b')));
class Mine extends util.MIMEType {}
console.log(String(new Mine('a/b')), new Mine('a/b') instanceof util.MIMEType, Object.getPrototypeOf(Mine) === util.MIMEType);
console.log(JSON.stringify(util.diff('12345678', '12!!5!7!')), JSON.stringify(util.diff(['a', 'b'], ['b'])), util.diff('a', 'a'));
console.log(attempt(() => util.diff(1, 'a')), attempt(() => util.diff([1], ['a'])));
console.log(util.toUSVString('a\\ud800b').charCodeAt(1), util.toUSVString(5));
console.log(util.getSystemErrorName === util.getSystemErrorName, new Set([util.diff]).has(util.diff));
`,
} satisfies ParityCase;
