/**
 * Node runs `internal/errors` at bootstrap: a guest's `Array.prototype.includes` replaced before its first
 * `require` of a builtin reaches none of the registrations (`E()` reads `otherClasses.includes` live).
 * `node-cli-eval`: a fresh realm, so this is each module's first load.
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const script = `
const native = Array.prototype.includes;
Array.prototype.includes = function (v, ...rest) {
  if (typeof v === 'function') throw new Error('patched includes');
  return Reflect.apply(native, this, [v, ...rest]);
};
for (const [id, name] of [['readline', 'createInterface'], ['perf_hooks', 'performance'], ['util', 'parseArgs'], ['stream', 'Readable'], ['stream/web', 'ReadableStream'], ['zlib', 'createGzip']]) {
  try { console.log(id, typeof require(id)[name]); } catch (e) { console.log(id, 'throws', e.message); }
}
try { require('util').parseArgs({ args: 1 }); } catch (e) { console.log(e.code); }
`;

const invocations: readonly NodeCliEvalInvocation[] = [
  { label: 'errors-before-guest-code', nodeArgv: ['-e', script] },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: invocations.length,
  nodeCliEval: { sequential: invocations },
};

export default c;
