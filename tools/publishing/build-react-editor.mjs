import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { LINK, metafileInputs, recordBundleInputs } from './third-party-notices.mjs';

// Keep Monaco's module singletons separate from a host's own editor. A CSS
// import in the consumer would style the whole page instead of our shadow root.
const root = fileURLToPath(new URL('../../packages/react/', import.meta.url));
const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  stdin: {
    resolveDir: root,
    contents: "export { editor } from 'monaco-editor/esm/vs/editor/editor.api.js'",
  },
  format: 'esm',
  bundle: true,
  target: 'es2022',
  loader: { '.ttf': 'dataurl' },
  outfile: 'dist/monaco.js',
  metafile: true,
  write: false,
});
const js = outputFiles.find((file) => file.path.endsWith('.js'));
const css = outputFiles.find((file) => file.path.endsWith('.css'));
await writeFile(
  js.path,
  `${js.text}\nexport const styles = ${JSON.stringify(css.text)};\n${LINK}\n`,
);
recordBundleInputs(
  root,
  {
    [js.path]: new Set(Object.values(metafileInputs(metafile, root)).flat()),
  },
  { reset: true },
);
