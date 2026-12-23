import type { ParityCase } from '../../src/types.ts';

/** ADR-0638: a path with whitespace, a `vm` script's `filename` (jiti), and the slot when the guest owns it. */
export default {
  patchesSharedRealm: true,
  code: "require('./my app/main.js');",
  setup: {
    files: {
      'my app/who.js': `const { basename } = require('path');
module.exports = function who() {
  const prev = Error.prepareStackTrace;
  Error.prepareStackTrace = (_, sites) => sites;
  const [, site] = new Error().stack;
  Error.prepareStackTrace = prev;
  const name = site.getFileName();
  return JSON.stringify([name && basename(name), site.getLineNumber(), site.getColumnNumber(), site.isEval(), site.getEvalOrigin(), site.getFunctionName()]);
};
`,
      'my app/main.js': String.raw`const who = require('./who.js'); console.log('spaced folder', who());
const vm = require('vm');
const path = require('path');
console.log('spaced file', require('./a b.js'));
for (const name of ['app.ts', 'my app.ts'])
  console.log('vm', vm.runInThisContext('(who) => who()', { filename: path.join(__dirname, name) })(who));
console.log('vm Script', new vm.Script('\n(who) => who()', { filename: path.join(__dirname, 'b.ts') }).runInThisContext()(who));
const line = (error) => error.stack.split('\n')[0];

import('./m b.mjs').then(() => {
// A subclass's own slot is not the realm's.
class Custom extends Error {}
Custom.prepareStackTrace = () => 'subclass';
console.log(Object.hasOwn(Custom, 'prepareStackTrace'), line(new Error('plain')));

// A guest's accessor (error-callsites) stays its own when a module that assigns the hook loads.
const seen = [];
let hook = (error) => 'guest ' + error.message;
Object.defineProperty(Error, 'prepareStackTrace', {
  configurable: true,
  get: () => hook,
  set: (value) => { seen.push(typeof value); hook = value; },
});
require('./assigns.js');
console.log(seen.join(), line(new Error('x')));
});
`,
      'my app/a b.js': "module.exports = require('./who.js')();\n",
      'my app/assigns.js': "Error.prepareStackTrace = (error) => 'assigned ' + error.message;\n",
      'my app/m b.mjs': `import who from './who.js';
// Lines and columns of an ES module's frames: backlog esm-stack-positions.
const [file, , , ...rest] = JSON.parse(who());
console.log('esm', file, JSON.stringify(rest));
`,
    },
  },
} satisfies ParityCase;
