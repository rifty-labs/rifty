import type { ParityCase } from '../../src/types.ts';
import { inspectVmValues } from './inspect-values.case.ts';

/**
 * Values of a `node:vm` context (QuickJS engine) that inspect otherwise than in Node v24.16.0: the
 * membrane shows no slot of a `Map`/`Set`/boxed value, no source text of a function, no subclass of a
 * `Date`, and an array's elements only (compat modules.md, `backlog/runtime-js/vm-membrane-percent-s-branch`).
 */
const c: ParityCase = {
  code: inspectVmValues(`
      '(function f() {})', '(class K {})', '() => 1', 'new Map([[1, { a: 1 }]])', 'new Set([1])',
      'Object.assign([1], { k: 1 })', 'Array.prototype', 'Object', 'new Number(3)', 'new Array(3)',
      'new (class D extends Date {})(0)',
  `),
  nodeDeclared: (stdout) =>
    stdout
      .replaceAll(
        /\| (?:function f\(\) \{\}|class K \{\}|\(\) => 1|function Object\(\) \{ \[native code\] \}) \|/g,
        '| function () { [native code] } |',
      )
      .replaceAll('D 1970', '1970')
      .replaceAll('[class K]', '[Function: K]')
      .replace(/^(new Map.*?) \| .*$/m, '$1 | Map {} | Map {} | { value: Map {} }')
      .replace(/^(new Set.*?) \| .*$/m, '$1 | Set {} | Set {} | { value: Set {} }')
      .replaceAll('[ 1, k: 1 ]', '[ 1 ]')
      .replace('Object(0) [] |  |', 'Object(0) [] | Object(0) [] |')
      .replaceAll('[Number: 3]', 'Number {}')
      .replaceAll('[ <3 empty items> ]', '[ undefined, undefined, undefined ]'),
};

export default c;
