/**
 * Load-time host reads (ADR-0620 §Across the switch). A chunk an op asks for before the no-COI
 * runner lands evaluates before or after Node's globals install, by timing: what its load-time
 * code captures would differ. So that code reads no host global. Allowed: ECMAScript's own globals
 * (a fresh `vm` context's) but `Proxy`, which the install replaces, and the host names the install
 * leaves (`LEFT_BY_INSTALL`); `globalThis` counts as a host read. Names resolve by scope (the
 * TypeScript binder).
 * Load-time = top level, class heritage, computed names, static fields and blocks, and every
 * function a load-time call runs or is handed: an IIFE, a local function called by name, a
 * bundler's module wrapper (`__commonJS(fn)`, `__esm({ m() {} })`), `.call`/`.apply`. Other bodies
 * run when called. Limits: a function reached through a member or a reassigned variable (`o.f()`)
 * is not entered; names only — a load-time read of a member the install patches on an intrinsic
 * (`Promise.prototype.then`) passes.
 */
import vm from 'node:vm';
import ts from 'typescript';

/** Host globals the runner's install does not replace (`installRuntimeGlobals`, keepalives). */
export const LEFT_BY_INSTALL = ['TextDecoder', 'TextEncoder'];
const ALLOWED = new Set([
  ...vm.runInNewContext('Object.getOwnPropertyNames(globalThis)'),
  ...LEFT_BY_INSTALL,
  'arguments',
]);
ALLOWED.delete('globalThis');
ALLOWED.delete('Proxy'); // `proxyIdentity` replaces it.

/** A name that neither reads nor resolves: a member, key, label, or the other side of an import/export. */
function isKey(id) {
  const parent = id.parent;
  if (ts.isPropertyAccessExpression(parent) || ts.isMetaProperty(parent)) return parent.name === id;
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

const unwrap = (node) => (ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node);
const isStatic = (member) =>
  member.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword);

/** Host globals `code` (one emitted ES module) reads at load, each once. */
export function loadTimeHostReads(code) {
  const name = '/chunk.js';
  const file = ts.createSourceFile(name, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const options = { allowJs: true, noLib: true, noResolve: true, types: [], noEmit: true };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (path) => (path === name ? file : undefined);
  host.fileExists = (path) => path === name;
  const checker = ts.createProgram([name], options, host).getTypeChecker();
  const reads = new Set();
  const entered = new Set();

  /** The local function `callee` names, if it names one. */
  const localFunction = (callee) => {
    if (!ts.isIdentifier(callee)) return undefined;
    const declaration = checker.getSymbolAtLocation(callee)?.valueDeclaration;
    if (declaration && ts.isFunctionDeclaration(declaration)) return declaration;
    const init = declaration && ts.isVariableDeclaration(declaration) && declaration.initializer;
    return init && ts.isFunctionLike(unwrap(init)) ? unwrap(init) : undefined;
  };
  /** A function a load-time call runs or is handed, or an object of them. */
  const enter = (handed) => {
    const node = unwrap(handed);
    if (ts.isFunctionLike(node)) {
      if (entered.has(node)) return;
      entered.add(node);
      if (node.name && ts.isComputedPropertyName(node.name)) load(node.name);
      for (const parameter of node.parameters)
        if (parameter.initializer) load(parameter.initializer);
      if (node.body) load(node.body);
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (property.name && ts.isComputedPropertyName(property.name)) load(property.name);
        if (ts.isMethodDeclaration(property)) enter(property);
        else if (ts.isPropertyAssignment(property)) enter(property.initializer);
        else load(property);
      }
    } else load(node);
  };
  function load(node) {
    if (ts.isFunctionLike(node)) {
      if (node.name && ts.isComputedPropertyName(node.name)) load(node.name);
      return;
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      let callee = unwrap(node.expression);
      if (ts.isPropertyAccessExpression(callee) && ['call', 'apply'].includes(callee.name.text))
        callee = unwrap(callee.expression);
      enter(localFunction(callee) ?? callee);
      for (const argument of node.arguments ?? []) enter(argument);
      return;
    }
    if (ts.isClassLike(node)) {
      for (const clause of node.heritageClauses ?? []) load(clause);
      for (const member of node.members) {
        if (member.name && ts.isComputedPropertyName(member.name)) load(member.name);
        if (ts.isClassStaticBlockDeclaration(member)) load(member.body);
        else if (ts.isPropertyDeclaration(member) && member.initializer && isStatic(member))
          load(member.initializer);
      }
      return;
    }
    if (ts.isIdentifier(node) && !isKey(node) && !ALLOWED.has(node.text)) {
      const symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node);
      // Unresolved, or the binder's own `globalThis` (no declaration): the host's.
      if (!symbol?.declarations?.length) reads.add(node.text);
    }
    ts.forEachChild(node, load);
  }
  load(file);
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
