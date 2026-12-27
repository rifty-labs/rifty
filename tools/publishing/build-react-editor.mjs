import { writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { LINK, metafileInputs, recordBundleInputs } from './third-party-notices.mjs';

// Keep Monaco's module singletons separate from a host's own editor. A CSS
// import in the consumer would style the whole page instead of our shadow root.
const root = fileURLToPath(new URL('../../packages/react/', import.meta.url));
const { outputFiles, metafile } = await build({
  absWorkingDir: root,
  // editor.api.js also installs a global API and configures the host's AMD loader.
  entryPoints: ['monaco-editor/esm/vs/editor/standalone/browser/standaloneEditor.js'],
  sourcemap: 'external',
  format: 'esm',
  bundle: true,
  target: 'es2022',
  loader: { '.ttf': 'dataurl' },
  outfile: 'dist/monaco.js',
  metafile: true,
  write: false,
});
const js = outputFiles.find((file) => file.path.endsWith('.js'));
// The ES floor gate resolves Position.with calls to their original Monaco sites.
const map = outputFiles.find((file) => file.path.endsWith('.js.map'));
await writeFile(map.path, map.contents);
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
