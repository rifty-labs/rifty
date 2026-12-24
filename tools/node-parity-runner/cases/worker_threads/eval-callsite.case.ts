import type { ParityCase } from '../../src/types.ts';

/** A hook in an eval Worker names its code `[worker eval]`, a name V8 takes no `sourceURL` for (ADR-0638). */
export default {
  code: String.raw`const { Worker } = require('worker_threads');
new Worker(${'`'}function who() {
  const prev = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, sites) => sites;
  const [, site] = new Error().stack;
  Error.prepareStackTrace = prev;
  return [site.getFileName(), site.isEval(), site.getLineNumber(), site.getColumnNumber(), String(site)];
}
function caller() { return who(); }
require('worker_threads').parentPort.postMessage(caller());${'`'}, { eval: true }).on('message', (m) => console.log(JSON.stringify(m)));
`,
  kind: 'worker-env',
  expectedPhysicalWorkers: 1,
} satisfies ParityCase;
