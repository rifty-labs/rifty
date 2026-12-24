// ADR-0636: Node's own modules suspend too (`Readable.from`, `pipeline`, a stream's iterator), and
// what they call after an `await` is the program's: their text gets the loader's rewrite.
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: [
    fileURLToPath(
      new URL('../../packages/runtime-js/src/module-loader/script-rewrite.ts', import.meta.url),
    ),
  ],
  absWorkingDir: fileURLToPath(new URL('../../packages/runtime-js/', import.meta.url)),
  bundle: true,
  write: false,
  format: 'esm',
  platform: 'node',
  conditions: ['development', 'source'],
  logLevel: 'error',
});
const { rewriteScript } = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`
);
export const carried = (text) =>
  rewriteScript(text)
    .source.replace(/\bPromisePrototypeThen\(/g, 'ª.t(PromisePrototypeThen)(')
    // esbuild, which bundles these, prints `new (a?.b)()` without its parentheses.
    .replaceAll('new(ª?.a)', 'new(ª.a)')
    // The isolate's bundle takes some of them as text, and has to stay ASCII.
    .replaceAll('ª', '\\u00AA');
