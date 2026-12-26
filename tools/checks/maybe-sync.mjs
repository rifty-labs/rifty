#!/usr/bin/env node
/** Maybe-sync class gate (ADR-0667): what may answer now or later is named `*Now`, and its raw
 * result is only returned or handed to a helper of `maybe-sync.ts`, never awaited or bound, so a
 * throw now and a rejection later always reach the same handler. */
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const SOURCE_ROOTS = ['packages/workbench/src'];
const HELPERS = 'packages/workbench/src/workers/maybe-sync.ts';
/** Helpers whose result is itself maybe-sync. */
const RAW_HELPERS = new Set(['chain', 'always', 'loop', 'onLater']);
/** Callees that take a `*Now` function and call it under their own handling. */
const TAKERS = new Set(['then', 'later', 'chain', 'always', 'onLater']);

function normalized(path) {
  return path.split(sep).join('/').replace(/^\.\//, '');
}

const isNow = (name) => typeof name === 'string' && /Now$/.test(name);

function nameOf(node) {
  if (node === undefined) return null;
  if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) return node.text;
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return null;
}

function lineAndColumn(sourceFile, node) {
  const position = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
  return { line: position.line + 1, column: position.character + 1 };
}

function returnsMaybeSync(type, sourceFile) {
  return type !== undefined && /^MaybeSync\s*</.test(type.getText(sourceFile));
}

/** The type a declaration promises its callers return, when it is written. */
function declaredReturn(node) {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isMethodSignature(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node)
  )
    return node.type;
  if (
    (ts.isPropertySignature(node) ||
      ts.isPropertyDeclaration(node) ||
      ts.isVariableDeclaration(node)) &&
    node.type !== undefined &&
    ts.isFunctionTypeNode(node.type)
  )
    return node.type.type;
  return undefined;
}

function declarationName(node) {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent))
      return nameOf(parent.name);
    return node.name ? node.name.text : null;
  }
  return nameOf(node.name);
}

/** Where a raw result may go: returned, or the body of an arrow whose caller handles it. */
function inReturnPosition(node) {
  let current = node;
  for (;;) {
    const parent = current.parent;
    if (
      ts.isParenthesizedExpression(parent) ||
      ts.isAsExpression(parent) ||
      ts.isNonNullExpression(parent) ||
      ts.isSatisfiesExpression(parent) ||
      (ts.isConditionalExpression(parent) && parent.condition !== current) ||
      (ts.isBinaryExpression(parent) &&
        parent.right === current &&
        [
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.AmpersandAmpersandToken,
        ].includes(parent.operatorToken.kind))
    ) {
      current = parent;
      continue;
    }
    if (ts.isReturnStatement(parent)) return !insideTryBlock(parent);
    return ts.isArrowFunction(parent) && parent.body === current;
  }
}

/** A `try` around a return sees its throw now, never its rejection; its `finally` (also one after
 * the return's `catch`) runs before a Promise settles. `always`/`chain` take both. */
function insideTryBlock(node) {
  for (let current = node; current.parent !== undefined; current = current.parent) {
    const parent = current.parent;
    if (ts.isFunctionLike(parent)) return false;
    if (ts.isTryStatement(parent) && parent.tryBlock === current) return true;
    if (ts.isCatchClause(parent) && parent.parent.finallyBlock !== undefined) return true;
  }
  return false;
}

function rawHelperNames(sourceFile) {
  const names = new Set();
  for (const statement of sourceFile.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    if (!/maybe-sync(\.ts)?$/.test(statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (RAW_HELPERS.has(imported)) names.add(element.name.text);
    }
  }
  return names;
}

export function findMaybeSyncViolations(source, filePath) {
  const file = normalized(filePath);
  if (file.endsWith(HELPERS)) return [];
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const helpers = rawHelperNames(sourceFile);
  const violations = [];
  const report = (node, rule, message) =>
    violations.push({ file, ...lineAndColumn(sourceFile, node), rule, message });

  const visit = (node) => {
    const returned = declaredReturn(node);
    if (returnsMaybeSync(returned, sourceFile)) {
      const name = declarationName(node);
      if (!isNow(name))
        report(node, 'name', `${name ?? 'anonymous'} returns MaybeSync but is not named *Now`);
    }
    if (ts.isCallExpression(node)) {
      let expression = node.expression;
      while (ts.isParenthesizedExpression(expression)) expression = expression.expression;
      const callee = nameOf(expression);
      const raw = isNow(callee) || (ts.isIdentifier(expression) && helpers.has(callee));
      if (raw && !inReturnPosition(node))
        report(node, 'use', `${callee}(…) result must be returned or handed to a helper`);
    }
    if (
      (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) &&
      isNow(node.text) &&
      isValueReference(node)
    ) {
      const flow = referenceFlow(node);
      if (flow !== null) report(node, 'reference', `${node.text} ${flow}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return violations;
}

/** A use of a `*Now` name as a value, not its declaration, a property key or a type. */
function isValueReference(node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === node;
  if (
    (ts.isFunctionDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isPropertyAssignment(parent) ||
      ts.isParameter(parent) ||
      ts.isBindingElement(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent)) &&
    parent.name === node
  )
    return false;
  if (ts.isQualifiedName(parent) || ts.isTypeReferenceNode(parent)) return false;
  return true;
}

/** Why this function value may reach a caller outside the class, or null when it does not. */
function referenceFlow(node) {
  let current = ts.isPropertyAccessExpression(node.parent) ? node.parent : node;
  while (ts.isParenthesizedExpression(current.parent)) current = current.parent;
  const parent = current.parent;
  if (ts.isCallExpression(parent)) {
    if (parent.expression === current) return null;
    const taker = nameOf(parent.expression);
    return TAKERS.has(taker) ? null : `is handed to ${taker ?? 'a call'}, which may await it`;
  }
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) {
    const name = nameOf(parent.name);
    return isNow(name) ? null : `is bound to ${name ?? 'a name'}, not named *Now`;
  }
  if (ts.isShorthandPropertyAssignment(parent)) return null;
  if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const name = nameOf(parent.left);
    return isNow(name) ? null : `is assigned to ${name ?? 'a target'}, not named *Now`;
  }
  return null;
}

export function isProductionTypeScript(filePath) {
  const file = normalized(filePath);
  return (
    /\.[cm]?tsx?$/.test(file) &&
    !/\.d\.ts$/.test(file) &&
    !/\.(?:test|spec)(?:-fixture)?\.[cm]?tsx?$/.test(file) &&
    !file.includes('/test-fixtures/')
  );
}

function sourceFiles(root) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (isProductionTypeScript(relative(root, path))) files.push(path);
    }
  };
  for (const sourceRoot of SOURCE_ROOTS) walk(resolve(root, sourceRoot));
  return files;
}

export function scanMaybeSync(root = process.cwd()) {
  return sourceFiles(root).flatMap((path) =>
    findMaybeSyncViolations(readFileSync(path, 'utf8'), relative(root, path)),
  );
}

function main() {
  const violations = scanMaybeSync();
  if (violations.length === 0) {
    console.log('maybe-sync: OK (every *Now result returned or handed to a helper)');
    return;
  }
  console.error(`maybe-sync: ${violations.length} violation(s):`);
  for (const violation of violations) {
    console.error(`  ${violation.file}:${violation.line}:${violation.column} ${violation.message}`);
  }
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
