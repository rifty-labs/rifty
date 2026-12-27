import type { ParityCase } from '../../src/types.ts';

/** An error a program's own code throws inside a comparison: the frames from it to the program. */
export default {
  code: `
const assert = require('node:assert');
const util = require('node:util');
const compared = () => ({ get x() { throw new Error('mine'); } });
const nested = (value, depth) => depth === 0 ? value : [nested(value, depth - 1)];
function program(compare, depth) { compare(nested(compared(), depth), nested(compared(), depth)); }
// Node's file has one frame more until a comparison has thrown, once a process; the cases share a realm.
try { program(util.isDeepStrictEqual, 0); } catch (error) { console.log(error.stack.includes('at program')); }
// The names of the frames too: no receiver of ours before Node's function.
try { program(util.isDeepStrictEqual, 0); } catch (error) {
  console.log(error.stack.split('\\n').slice(1).map((line) => line.trim().split(' ').slice(1, -1).join(' ')).slice(0, 7).join(', '));
}
for (const [name, compare] of [
  ['isDeepStrictEqual', util.isDeepStrictEqual],
  ['deepStrictEqual', assert.deepStrictEqual],
  ['deepEqual', assert.deepEqual],
  ['notDeepStrictEqual', assert.notDeepStrictEqual],
  ['notDeepEqual', assert.notDeepEqual],
  ['partialDeepStrictEqual', assert.partialDeepStrictEqual],
  ['throws', (a, b) => assert.throws(() => { throw a; }, b)],
]) for (const depth of [0, 1, 2]) {
  try { program(compare, depth); console.log(name, depth, 'no throw'); } catch (error) {
    const frames = error.stack.split('\\n').filter((line) => /^ +at /.test(line));
    console.log(name, depth, error.message, frames.findIndex((line) => line.includes('at program')));
  }
}
`,
} satisfies ParityCase;
