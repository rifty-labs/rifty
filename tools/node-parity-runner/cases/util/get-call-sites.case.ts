import type { ParityCase } from '../../src/types.ts';

/** `util.getCallSites()`: who calls, in the file's own positions; `scriptId` is an id of rifty's, only its type is Node's. */
const c: ParityCase = {
  setup: {
    files: {
      'lib.js': `const { getCallSites } = require('node:util');
exports.who = (...args) => getCallSites(...args);
exports.nested = function nested(...args) {
  return exports.who(...args);
};
`,
      'esm.mjs': `import { getCallSites } from 'node:util';
export function asked() {
  return getCallSites(2);
}
export const sites = asked();
`,
    },
  },
  code: `
    const util = require('node:util');
    const { basename } = require('node:path');
    const { who, nested } = require('./lib.js');
    const show = (sites) =>
      sites.map(({ functionName, scriptName, lineNumber, columnNumber, column }) =>
        [functionName, basename(scriptName), lineNumber, columnNumber, column].join());
    class Shop {
      async sell() { return who(3); }
      static open() { return nested(4); }
    }
    console.log(show(who(1)), show(nested(2)));
    console.log(show(Shop.open()).slice(0, 3));
    const [first] = who(1);
    console.log(Object.keys(first).join(), Object.getPrototypeOf(first), typeof first.scriptId, Object.isExtensible(first));
    console.log(who(1)[0].scriptId === nested(1)[0].scriptId);
    console.log(util.getCallSites.name, util.getCallSites.length);

    const { stackTraceLimit } = Error;
    Error.stackTraceLimit = 1;
    console.log(nested(3).length, Error.stackTraceLimit);
    Error.stackTraceLimit = stackTraceLimit;
    let hooked = 0;
    const { prepareStackTrace } = Error;
    Error.prepareStackTrace = () => { hooked++; return 'mine'; };
    console.log(show(nested(2)), hooked);
    Error.prepareStackTrace = prepareStackTrace;

    for (const args of [[0], [201], [1.5], ['x'], [null], [1, 1], [1, null], [{ sourceMap: 1 }], [1, { sourceMap: 'a' }], [-1, 1]])
      try {
        console.log(util.getCallSites(...args).length);
      } catch (error) {
        console.log(error.name, error.code, error.message);
      }
    console.log(show(who(1, { sourceMap: true })), show(who(1, { sourceMap: false })), show(who({ sourceMap: false })).slice(0, 1));
    console.log(util.getCallSites(200).length <= 200);
    (async () => {
      console.log(show(await new Shop().sell()).slice(0, 2));
      const { sites } = await import('./esm.mjs');
      console.log(show(sites), sites[0].scriptName.startsWith('file:///'));
    })();
  `,
};

export default c;
