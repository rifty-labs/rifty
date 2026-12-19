/**
 * Load-time host reads (ADR-0620 §Across the switch). A chunk an op asks for before the no-COI
 * runner lands evaluates before or after Node's globals install, by timing: what its load-time
 * code captures would differ. So that code reads no host global. Allowed: ECMAScript's own globals
 * (a fresh `vm` context's) but `Proxy`, which the install replaces, and the host names the install
 * leaves (`LEFT_BY_INSTALL`); `globalThis` counts as a host read. One TypeScript program over the
 * chunks and what they import resolves names by scope and across chunks.
 * Load-time = top level, class heritage, computed names, static members, and every function or
 * class a load-time call runs, constructs or is handed (an IIFE, `new C`, a callback by name, a
 * bundler's module wrapper, a helper imported from another chunk or the start set), entered where
 * it is declared. Other bodies run when called. Limits: a function reached through a member
 * (`o.f()`), an alias (`var d = c; d()`, `(0, c)()`), a tagged template, a getter, iterator or
 * thenable is not entered; names only — a load-time read of a member the install patches on an
 * intrinsic (`Promise.prototype.then`) passes.
 */
import { posix } from 'node:path';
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

/**
 * Host globals each of `paths` (emitted ES modules, absolute paths) reads at load, by the file the
 * read is in. `read` gives a path's code, or undefined; the `.js` files they import are read too.
 */
export function loadTimeHostReadsOf(paths, read) {
  const options = {
    allowJs: true,
    noLib: true,
    types: [],
    noEmit: true,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
  const files = new Map();
  const source = (path) => {
    const key = posix.normalize(path);
    if (!files.has(key)) {
      const code = key.endsWith('.js') ? read(key) : undefined;
      const file =
        code === undefined
          ? undefined
          : ts.createSourceFile(key, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      files.set(key, file);
    }
    return files.get(key);
  };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = source;
  host.fileExists = (path) => source(path) !== undefined;
  host.readFile = (path) => source(path)?.text;
  host.getCurrentDirectory = () => '/';
  host.directoryExists = () => true;
  host.realpath = (path) => path;
  const checker = ts.createProgram(paths, options, host).getTypeChecker();
  const reads = new Map();
  const entered = new Set();

  /** The function or class `name` declares, wherever (an import followed). */
  const declared = (name) => {
    let symbol = checker.getSymbolAtLocation(name);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    if (!declaration) return undefined;
    if (ts.isFunctionDeclaration(declaration) || ts.isClassDeclaration(declaration))
      return declaration;
    const init =
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      unwrap(declaration.initializer);
    return init && (ts.isFunctionLike(init) || ts.isClassLike(init)) ? init : undefined;
  };
  /** A function or class a load-time call runs, constructs or is handed, or an object of them. */
  const enter = (handed) => {
    const node = unwrap(handed);
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) {
      if (entered.has(node)) return;
      entered.add(node);
      if (ts.isClassLike(node)) {
        for (const member of node.members) {
          if (ts.isConstructorDeclaration(member)) enter(member);
          else if (ts.isPropertyDeclaration(member) && member.initializer && !isStatic(member))
            load(member.initializer);
        }
        load(node);
        return;
      }
      if (node.name && ts.isComputedPropertyName(node.name)) load(node.name);
      for (const parameter of node.parameters) load(parameter);
      if (node.body) load(node.body);
    } else if (ts.isObjectLiteralExpression(node)) {
      for (const property of node.properties) {
        if (property.name && ts.isComputedPropertyName(property.name)) load(property.name);
        if (ts.isMethodDeclaration(property)) enter(property);
        else if (ts.isPropertyAssignment(property)) enter(property.initializer);
        else load(property);
      }
    } else {
      const target = ts.isIdentifier(node) ? declared(node) : undefined;
      if (target) enter(target);
      load(node);
    }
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
      enter(callee);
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
      if (!symbol?.declarations?.length) {
        const file = node.getSourceFile().fileName;
        if (!reads.has(file)) reads.set(file, new Set());
        reads.get(file).add(node.text);
      }
    }
    ts.forEachChild(node, load);
  }
  for (const path of paths) {
    const file = source(path);
    if (file === undefined) throw new Error(`load-time reads: no code for ${path}`);
    load(file);
  }
  return new Map([...reads].map(([file, names]) => [file, [...names]]));
}

/** Host globals `code`, one emitted ES module importing nothing it reads, reads at load. */
export function loadTimeHostReads(code) {
  const path = '/chunk.js';
  return loadTimeHostReadsOf([path], (p) => (p === path ? code : undefined)).get(path) ?? [];
}

/**
 * `report` from the packed consumer's `measure-bundles.mjs`: its toolchain row's `eitherSide`
 * (served paths); `read` gives a served path's code, or undefined.
 */
export function assertNoLoadTimeHostReads(report, read) {
  const chunks = report.rows.find((row) => row.name === 'toolchain')?.eitherSide ?? [];
  if (chunks.length === 0) throw new Error('toolchain: no chunk asked for before the runner lands');
  const failures = [...loadTimeHostReadsOf(chunks, read)].map(
    ([path, names]) => `${path} reads ${names.join(', ')} at load`,
  );
  if (failures.length > 0)
    throw new Error(
      `Chunks evaluated on either side of the switch read host globals at load (ADR-0620):\n${failures.join('\n')}`,
    );
  return chunks.length;
}
