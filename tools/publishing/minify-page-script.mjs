// esbuild plugin: the page scripts a module holds as template literals (the WebSocket bridge) ship
// without comments, indentation and long local names. The source stays as written: whatever is edited
// there goes through. Whitespace and identifiers only, so no expression is rewritten. An interpolation
// is one whole value (`JSON.stringify(…)`, a regular expression), outside quotes: quotes, parentheses and
// local names around it may change, as may the space before it (`1 - ${-1}` becomes `1--1`).
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import ts from 'typescript';

const FILES = /packages\/net\/src\/ws\/browser-client-script\.ts$/;
const hole = (index) => `__riftyHole${index}__`;

/** The body of a template literal that evaluates to `text`. */
const escapeTemplate = (text) => text.replace(/\\|`|\$\{/gu, '\\$&');

/** @param {string} source TypeScript whose every template literal of over 1 KB is a script. */
export async function minifyPageScripts(source, path) {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const scripts = [];
  const visit = (node) => {
    if (ts.isTemplateLiteral(node) && node.getWidth(file) > 1024) scripts.push(node);
    else ts.forEachChild(node, visit);
  };
  visit(file);
  if (scripts.length === 0) throw new Error(`${path}: no page script`);
  let out = source;
  for (const node of scripts.reverse()) {
    if (ts.isTaggedTemplateExpression(node.parent))
      throw new Error(`${path}: a page script has a tag, which reads the text as written`);
    const spans = ts.isTemplateExpression(node) ? node.templateSpans : [];
    const text = [
      spans.length > 0 ? node.head.text : node.text,
      ...spans.flatMap((span, index) => [hole(index), span.literal.text]),
    ].join('');
    const { code } = await transform(text, {
      minifyWhitespace: true,
      minifyIdentifiers: true,
      charset: 'utf8',
      legalComments: 'none',
    });
    let body = escapeTemplate(code.trimEnd());
    spans.forEach((span, index) => {
      const parts = body.split(hole(index));
      if (parts.length !== 2)
        throw new Error(
          `${path}: \${${span.expression.getText(file)}} is not one value in the script`,
        );
      body = parts.join(`\${${span.expression.getText(file)}}`);
    });
    out = `${out.slice(0, node.getStart(file))}\`${body}\`${out.slice(node.end)}`;
  }
  return out;
}

export const minifyPageScript = {
  name: 'rifty-minify-page-script',
  setup(build) {
    build.onLoad({ filter: FILES }, async ({ path }) => ({
      contents: await minifyPageScripts(await readFile(path, 'utf8'), path),
      loader: 'ts',
    }));
  },
};
