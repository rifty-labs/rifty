import type { ParityCase } from '../../src/types.ts';

/** CallSites handed to a guest's `Error.prepareStackTrace` name the module file: callsites, depd, pino, import-fresh. */
export default {
  patchesSharedRealm: true,
  // A folder of its own: at the root every absolute path of the host would be the program's.
  code: "require('./project/main.js');",
  setup: {
    files: {
      'project/main.js': String.raw`const first = require('./who.js')(); const R = __dirname;
const who = require('./who.js');
const show = (label, sites) => { for (const s of sites) console.log(label, JSON.stringify(s).replaceAll(R, '<R>')); };
show('line 1', first);
function named() { return who(); }
show('named', named());
show('arrow', (() => who())());
show('anonymous', [0].map(function () { return who(); })[0].slice(0, 1));
class Box { get() { return who(); } static make() { return who(); } constructor() { this.sites = who(); } }
show('method', new Box().get());
show('static', Box.make());
show('new', new Box().sites);
const o = { run: () => who(), go() { return who(); } };
show('object', [...o.run().slice(0, 1), ...o.go().slice(0, 1)]);
show('eval', [eval('who.nearest()')]);
show('Function', [new Function('who', 'return who.nearest()')(who)]);
class Own extends Error {}
Own.prepareStackTrace = () => 'own';
console.log('heir', JSON.stringify(Object.getOwnPropertyDescriptor(Own, 'prepareStackTrace')), new Error('x').stack === 'own');
require('./dep.js');
(async () => { await null; show('async', (await (async function later() { await 0; return who(); })())); show('awaited', await require('./awaited.js')); await import('./esm.mjs'); })();
`,
      'project/who.js': `Error.stackTraceLimit = 30;
const sitesOf = () => {
  const prev = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, sites) => sites;
  const sites = new Error().stack;
  Error.prepareStackTrace = prev;
  return sites.slice(2);
};
module.exports = function who() {
  return sitesOf().filter((s) => String(s.getFileName()).includes(__dirname + '/') || String(s.getScriptNameOrSourceURL()).includes(__dirname + '/') ).map((s) => ({
    file: s.getFileName(), url: s.getScriptNameOrSourceURL(), line: s.getLineNumber(), // Line 1 keeps the wrapper's columns (compat "CJS stack positions").
    col: s.getLineNumber() === 1 ? undefined : s.getColumnNumber(), isEval: s.isEval(), origin: s.getEvalOrigin(),
    fn: s.getFunctionName(), type: s.getTypeName(), method: s.getMethodName(), top: s.isToplevel(), ctor: s.isConstructor(), native: s.isNative(), async: s.isAsync(),
    text: s.getLineNumber() > 1 ? String(s) : undefined,
  }));
};
module.exports.nearest = () => {
  const s = sitesOf()[0];
  return { file: s.getFileName(), isEval: s.isEval(), fn: s.getFunctionName() };
};
`,
      'project/dep.js': `const who = require('./who.js');
for (const s of who()) console.log('dep', JSON.stringify([s.file, s.line, s.fn, s.isEval]).replaceAll(__dirname, '<R>'));
`,
      // Frames behind an `await`, on the wrapper's line 1 and below: both column corrections at once.
      'project/awaited.js': `const who = require('./who.js'); module.exports = (async () => { await 0; const one = (await 1, who()); const two = await inner(await 2);
  await 0; return [...one, ...two, ...(await 3, who())]; })(); async function inner(v) { await v; return who(); }
`,
      'project/esm.mjs': `import who from './who.js';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
const R = dirname(fileURLToPath(import.meta.url));
const show = (label, sites) => { for (const s of sites) console.log(label, JSON.stringify(s).replaceAll(R, '<R>')); };
// Lines and columns of an ES module's frames: backlog esm-stack-positions.
const own = (sites) => sites.filter((s) => s.file.endsWith('esm.mjs')).map(({ line, col, text, ...s }) => ({ ...s, text: text?.replace(/:\\d+:\\d+/, '') }));
show('esm', own(who()));
function inner() { return who(); }
show('esm fn', own(inner()));
`,
    },
  },
} satisfies ParityCase;
