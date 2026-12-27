import type { ParityCase } from '../../src/types.ts';
import { mainHookCase } from './main-hook-programs.ts';

/** `require` reads an accessor-defined hook as often as Node, once the module is in `require.cache`. */
const files = {
  'project/none/package.json': '{}',
  'project/module/package.json': '{"type":"module"}',
  'project/module/x.js': 'export const x = 2;',
  'project/none/x.js': 'export const x = 2;',
  'project/none/x': 'export const x = 2;',
  'project/none/x.foo': 'export const x = 2;',
  'project/none/x.ts': 'export const x: number = 2;',
  'project/none/rewritten': 'export const k = 1;',
  'project/reads.cjs': `const files = { "./module/x.js": ".js", "./none/x.js": ".js", "./none/x": ".js", "./none/x.foo": ".foo", "./none/x.ts": ".ts" };
const js = require.extensions[".js"];
for (const [file, key] of Object.entries(files)) {
  let reads = 0;
  Object.defineProperty(require.extensions, key, {
    configurable: true,
    get() { const i = ++reads; return (m) => (m.exports = [i, require.resolve(file) in require.cache]); },
  });
  console.log(file, require(file), reads);
  delete require.extensions[key];
  if (key === ".js") require.extensions[key] = js;
}
Object.defineProperty(require.extensions, ".js", { get() {
  require("node:fs").writeFileSync("none/rewritten", "export const k = 2;");
  return js;
} });
console.log(require("./none/rewritten").k);`,
};

export default mainHookCase([['reads.cjs']], files) satisfies ParityCase;
