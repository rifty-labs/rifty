#!/usr/bin/env node
/** One-remover gate for the installer: what npm-client takes off the disk or moves goes through
 * `tree-remover.ts`, which refuses what is the user's. */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SOURCE_ROOT = 'packages/npm-client/src';
const REMOVER = `${SOURCE_ROOT}/tree-remover.ts`;
/** Its own store of substitutes, outside every project. */
const EXEMPT = new Set([REMOVER, `${SOURCE_ROOT}/twin-delivery.ts`]);
const MUTATORS = new Set(
  ['rm', 'rmdir', 'unlink', 'rename'].flatMap((name) => [name, `${name}Sync`]),
);

/** A mutator by any spelling: called, passed on, taken out of its object. */
export function findRemovals(source, fileName) {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found = [];
  const add = (node, name) => {
    const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
    found.push({ line: line + 1, name });
  };
  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node) && MUTATORS.has(node.name.text))
      add(node, node.name.text);
    else if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      MUTATORS.has(node.argumentExpression.text)
    )
      add(node, node.argumentExpression.text);
    else if (ts.isBindingElement(node)) {
      const name = node.propertyName ?? node.name;
      if (ts.isIdentifier(name) && MUTATORS.has(name.text)) add(node, name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

const isProduction = (path) =>
  path.endsWith('.ts') &&
  !/\.(?:test|d)\.ts$/.test(path) &&
  !/\/(?:_test-fixtures|generated)\//.test(path);

function main() {
  const root = resolve(fileURLToPath(new URL('../../', import.meta.url)));
  const files = readdirSync(join(root, SOURCE_ROOT), { recursive: true })
    .map((name) =>
      relative(root, join(root, SOURCE_ROOT, String(name)))
        .split(sep)
        .join('/'),
    )
    .filter((path) => isProduction(path) && !EXEMPT.has(path));
  if (files.length === 0) throw new Error(`no sources below ${SOURCE_ROOT}`);
  const wrong = files.flatMap((path) =>
    findRemovals(readFileSync(join(root, path), 'utf8'), path).map(
      ({ line, name }) => `${path}:${line} ${name}`,
    ),
  );
  if (wrong.length > 0) {
    console.error(`npm-removals: ${wrong.length} beside ${REMOVER}:\n${wrong.join('\n')}`);
    process.exitCode = 1;
  } else console.log(`npm-removals: OK (${files.length} files)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
