/**
 * An aborted `http.get` and `fs.createReadStream` emit Node's one `AbortError` class. `node-cli-eval`:
 * the in-process realm has no `node:http`.
 */
import type { NodeCliEvalInvocation, ParityCase } from '../../src/types.ts';

const script = `
const stream = require('stream');
const why = new Error('why');
const failure = (start) => new Promise((resolve) => {
  const ac = new AbortController();
  start(ac.signal).once('error', resolve);
  ac.abort(why);
});
(async () => {
  const core = await failure((signal) => stream.addAbortSignal(signal, new stream.PassThrough()));
  const made = {
    http: await failure((signal) => require('http').get({ port: 9, signal })),
    fs: await failure((signal) => require('fs').createReadStream('/', { signal })),
  };
  for (const [label, e] of Object.entries(made))
    console.log(label, e.name, e.code, e.message, e.cause === why, e.constructor === core.constructor,
      e instanceof core.constructor, e.stack.split('\\n')[0], Reflect.ownKeys(e).map(String).sort().join());
})();
`;

const invocations: readonly NodeCliEvalInvocation[] = [
  { label: 'abort-error-fs-http', nodeArgv: ['-e', script] },
];

const c: ParityCase = {
  kind: 'node-cli-eval',
  code: '',
  cwd: '/',
  expectedPhysicalWorkers: invocations.length,
  nodeCliEval: { sequential: invocations },
};

export default c;
