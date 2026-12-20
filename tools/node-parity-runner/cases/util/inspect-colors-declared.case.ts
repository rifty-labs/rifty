import type { ParityCase } from '../../src/types.ts';

/**
 * `util.inspect` `colors` rows declared to differ from Node v24.16.0 (owner:
 * `backlog/runtime-js/inspect-colors-ceilings`). Each `nodeDeclared` rewrites Node's line to
 * rifty's; a fix turns the row red and it moves to `inspect-colors`.
 */
const internalFrame = '    at Object.h (node:internal/modules/cjs/loader:1:1)';
const c: ParityCase = {
  cwd: '/my project',
  code: `
    const util = require('node:util');
    const cwd = require('node:process').cwd();
    const fileCwd = require('node:url').pathToFileURL(cwd).href;
    const show = (label, text) => console.log(label, JSON.stringify(text.split(fileCwd).join('<file-cwd>')));
    // Node greys every BuiltinModule id, internal/* included; rifty's registry has no internal ids.
    const internal = new Error('x');
    internal.stack = 'Error: x\\n${internalFrame}';
    show('internal-frame', util.inspect(internal, { colors: true }));
    // A frame with the cwd only as a file URL needs that URL: rifty's url.pathToFileURL reads these live.
    const esm = new Error('x');
    esm.stack = 'Error: x\\n    at k (' + fileCwd + '/m.mjs:1:1)';
    const saved = {};
    for (const name of ['split', 'endsWith', 'startsWith']) {
      saved[name] = String.prototype[name];
      String.prototype[name] = () => { throw new Error('replaced ' + name); };
    }
    let text;
    try {
      text = util.inspect(esm, { colors: true });
    } catch (e) {
      text = 'threw ' + e.message;
    }
    Object.assign(String.prototype, saved);
    show('replaced-file-frame', text);
    // Options read as main: the legacy depth, an own stylize ignored; colors read through the chain.
    show('legacy-depth', util.inspect({ a: { b: 1 } }, false, 0));
    show('own-stylize', util.inspect([1], { stylize: (t, st) => '<' + st + '|' + t + '>' }));
    show('colors-inherited', util.inspect([1], Object.create({ colors: true })));
    show('colors-hidden', util.inspect([1], Object.defineProperty({}, 'colors', { value: true })));
  `,
  nodeDeclared: (stdout) =>
    stdout
      .replace(`\\u001b[90m${internalFrame}\\u001b[39m`, internalFrame)
      .replace(/^replaced-file-frame .*$/m, 'replaced-file-frame "threw replaced startsWith"')
      .replace('legacy-depth "{ a: [Object] }"', 'legacy-depth "{ a: { b: 1 } }"')
      .replace('own-stylize "[ <number|1> ]"', 'own-stylize "[ 1 ]"')
      .replace('colors-inherited "[ 1 ]"', 'colors-inherited "[ \\u001b[33m1\\u001b[39m ]"')
      .replace('colors-hidden "[ 1 ]"', 'colors-hidden "[ \\u001b[33m1\\u001b[39m ]"'),
};

export default c;
