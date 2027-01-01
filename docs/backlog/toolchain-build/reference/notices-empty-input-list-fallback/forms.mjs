// node docs/backlog/toolchain-build/reference/notices-empty-input-list-fallback/forms.mjs
// Every text holds code, so the honest verdict is red.
import { esbuildAt, verdicts } from './checkers.mjs';

const show = (text) => console.log(`${verdicts(text)}${JSON.stringify(text).slice(0, 150)}`);
const helper = 'var __defProp = Object.defineProperty;\n';
console.log('# code with no helper (control), then behind one helper');
show('real();');
for (const code of [
  'var require_dep = __commonJS({ "dep.js"(exports) { exports.x = 1; } });',
  'function join(a, b) { return a + "/" + b; }',
  'export function join(a, b) { return a + "/" + b; }',
  'const secret = "x";',
  'let secret = "x";',
  'class Secret {}',
  'real();',
  'export const secret = "x";',
  'export default "secret";',
  '(() => { real(); })();',
])
  show(helper + code);

console.log('# code shaped like a helper');
for (const text of [
  'var __x = (() => { real(); })();',
  'var __myCode = () => real();',
  'var __a = "("; real(")");',
  'var __a = "http://x"; real();',
  'var __a = "/*"; real(); var __b = "*/";',
  'var __a = 1\nreal();',
  'import "a/*"; real(); import "*/b";',
  'var __defProp = (() => { real(); })();',
])
  show(text);

for (const version of ['0.28.0', '0.27.7']) {
  const { esbuild } = esbuildAt(version);
  const build = async (contents, options) =>
    (await esbuild.build({ stdin: { contents }, bundle: true, write: false, ...options }))
      .outputFiles[0].text;
  console.log(
    `# esbuild ${version} output: helpers and code merged by a second pass with minifySyntax`,
  );
  const once = await build('export const join = (a, b) => a + "/" + b;', {
    format: 'esm',
    keepNames: true,
  });
  show((await esbuild.transform(once, { minifySyntax: true })).code);
  console.log(`# esbuild ${version} output: an IIFE with globalName '__lib'`);
  show(
    await build('globalThis.a = 1; const c = real(); export { c };', {
      format: 'iife',
      globalName: '__lib',
    }),
  );
  console.log(`# esbuild ${version} output: a source whose own top-level names start with '__'`);
  show(
    await build(
      'const __init = () => { globalThis.a = 1; var c = real(); return c; }; export { __init };',
      { format: 'esm' },
    ),
  );
}
