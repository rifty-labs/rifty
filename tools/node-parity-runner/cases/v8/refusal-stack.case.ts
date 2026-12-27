import type { ParityCase } from '../../src/types.ts';

// A value V8 refuses, however deep: the stack starts at `v8.serialize`, so the program's frames are in it.
export default {
  code: `
const v8 = require('node:v8');
function saveCache(value) { return v8.serialize(value); }
const frames = (error) => error.stack.split('\\n').slice(1).map((line) => line.trim().split(' ').slice(0, 2).join(' '));
for (const value of [() => {}, { func() {} }, { a: { b: [new Map([[1, { c: { d: { func() {} } } }]])] } }]) {
  try { saveCache(value); } catch (error) { console.log(error.name, error.message, frames(error).slice(0, 3)); }
}
const own = new v8.Serializer();
own._getDataCloneError = Error;
(function direct() { try { own.writeValue({ func() {} }); } catch (error) { console.log(frames(error).slice(0, 2)); } })();
`,
} satisfies ParityCase;
