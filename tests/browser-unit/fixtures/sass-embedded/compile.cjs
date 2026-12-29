// As `@angular/build` 22.3.2 calls it: one async compiler, stylesheets from strings, a file importer.
const { mkdirSync, writeFileSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const sass = require('sass-embedded');

mkdirSync('src', { recursive: true });
writeFileSync('src/_palette.scss', '$brand: #336699;\n@mixin card { border: 1px solid $brand; }\n');
const from = pathToFileURL(`${process.cwd()}/src/`).href;
const here = (text) => text.replaceAll(from, 'src/').replaceAll(process.cwd(), '.');
const styles = `@use 'theme:palette';
@use 'sass:color';
:host { .card { @include palette.card; color: color.scale(palette.$brand, $lightness: 20%); } }
@warn 'once';`;

(async () => {
  const warnings = [];
  const compiler = await sass.initAsyncCompiler();
  const options = {
    url: new URL('app.scss', from),
    sourceMap: true,
    style: 'compressed',
    importers: [{ findFileUrl: async (name) => new URL(name.replace('theme:', ''), from) }],
    logger: { warn: (message) => warnings.push(message) },
  };
  const { css, sourceMap, loadedUrls } = await compiler.compileStringAsync(styles, options);
  const failed = await compiler
    .compileStringAsync('a { b: $none }', options)
    .catch(({ sassMessage, span }) => [sassMessage, here(span.url.href), span.start.column]);
  await compiler.dispose();
  const loaded = loadedUrls.map(({ href }) => here(href));
  const sources = sourceMap.sources.map((source) => here(source));
  console.log(
    JSON.stringify({
      info: sass.info,
      css,
      loaded,
      sources,
      mappings: sourceMap.mappings,
      warnings,
      failed,
    }),
  );
})();
