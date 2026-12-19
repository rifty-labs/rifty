/**
 * Load-time host reads (ADR-0620 §Across the switch). A chunk the no-COI owner's start set imports
 * on demand (apply, installer, claims, project command, …), but the runner, can be asked for
 * before the runner lands: it evaluates before or after Node's globals install, by timing, and
 * what its load-time code captures would differ. So that code reads no host global. Allowed:
 * ECMAScript's own globals (a fresh `vm` context's) and the host names the install leaves
 * (`LEFT_BY_INSTALL`); `globalThis` counts as a host read.
 * Load-time = top level, class heritage, computed member names, static fields and blocks; function
 * bodies run when called. Limits: names only — a load-time read of a member the install patches on
 * an intrinsic (`Promise.prototype.then`, `Error.prepareStackTrace`) passes.
 */
import vm from 'node:vm';
import ts from 'typescript';

/** Host globals the runner's install does not replace (`installRuntimeGlobals`, keepalives). */
export const LEFT_BY_INSTALL = ['TextDecoder', 'TextEncoder'];
const ALLOWED = new Set([
  ...vm.runInNewContext('Object.getOwnPropertyNames(globalThis)'),
  ...LEFT_BY_INSTALL,
]);
ALLOWED.delete('globalThis');

/** A name that binds (a variable, parameter, function, class, import), not one that reads. */
function isBinding(id) {
  const parent = id.parent;
  if (ts.isBindingElement(parent)) return parent.name === id;
  return (
    (ts.isVariableDeclaration(parent) ||
      ts.isParameter(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isClassExpression(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent) ||
      ts.isImportSpecifier(parent)) &&
    parent.name === id
  );
}

/** A name that neither binds nor reads: a member, key, label, or the other side of an import/export. */
function isKey(id) {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent)) return parent.name === id;
  if (ts.isBindingElement(parent)) return parent.propertyName === id;
  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) return true;
  if (ts.isBreakOrContinueStatement(parent) || ts.isLabeledStatement(parent)) return true;
  return (
    (ts.isPropertyAssignment(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isGetAccessorDeclaration(parent) ||
      ts.isSetAccessorDeclaration(parent)) &&
    parent.name === id
  );
}

/** Host globals `code` (one emitted ES module) reads at load, each once. */
export function loadTimeHostReads(code) {
  const file = ts.createSourceFile(
    'chunk.js',
    code,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  const declared = new Set();
  (function declarations(node) {
    if (ts.isIdentifier(node) && isBinding(node)) declared.add(node.text);
    ts.forEachChild(node, declarations);
  })(file);
  const reads = new Set();
  (function load(node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isClassLike(node)) {
      for (const clause of node.heritageClauses ?? []) load(clause);
      for (const member of node.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) load(member.name);
        if (ts.isClassStaticBlockDeclaration(member)) load(member.body);
        else if (
          ts.isPropertyDeclaration(member) &&
          member.initializer &&
          member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)
        )
          load(member.initializer);
      }
      return;
    }
    if (
      ts.isIdentifier(node) &&
      !isBinding(node) &&
      !isKey(node) &&
      !declared.has(node.text) &&
      !ALLOWED.has(node.text)
    )
      reads.add(node.text);
    ts.forEachChild(node, load);
  })(file);
  return [...reads];
}

/**
 * `report` from the packed consumer's `measure-bundles.mjs`: its toolchain row's `eitherSide`
 * (served paths); `read` gives a path's code.
 */
export function assertNoLoadTimeHostReads(report, read) {
  const chunks = report.rows.find((row) => row.name === 'toolchain')?.eitherSide ?? [];
  if (chunks.length === 0) throw new Error('toolchain: no chunk asked for before the runner lands');
  const failures = chunks.flatMap((path) => {
    const reads = loadTimeHostReads(read(path));
    return reads.length === 0 ? [] : [`${path} reads ${reads.join(', ')} at load`];
  });
  if (failures.length > 0)
    throw new Error(
      `Chunks evaluated on either side of the switch read host globals at load (ADR-0620):\n${failures.join('\n')}`,
    );
  return chunks.length;
}
