import type {
  ArrayPattern,
  AssignmentPattern,
  ExportAllDeclaration,
  ExportDefaultDeclaration,
  ExportNamedDeclaration,
  Identifier,
  ImportDeclaration,
  Literal,
  Node,
  ObjectPattern,
  Pattern,
  Program,
  RestElement,
  VariableDeclaration,
} from 'acorn';
import { EXPORT_READ } from '../builtins/vm/callsite-projection.ts';
import { type EsmEdit, stringLiteral } from './esm-edits.ts';
import { skipTrivia } from './source-trivia.ts';

export interface TransformHelperNames {
  readonly dynamicImport: string;
  readonly importStatic: string;
  readonly slots: string;
  readonly rebuildExports: string;
  readonly importMeta: string;
  readonly importMetaUrl: string;
  readonly metaDirname: string;
  readonly metaFilename: string;
  readonly metaMain: string;
  readonly assetPath: string;
  readonly metaResolve: string;
  readonly runtimeObject: string;
  /** Records the top-level await site the body suspends at (`esm-tla-sites.ts`). */
  readonly topLevelAwait: string;
}

export interface EsmImportBinding {
  /** The synthesized local namespace variable, e.g. `__m0`. */
  readonly ns: string;
  /** `'*'` for `import * as ns`, `'default'` for default, or the named binding. */
  readonly imported: string;
  readonly specifier: string;
}

export interface LinkedNamedReexport {
  readonly specifier: string;
  readonly imported: string;
  readonly exported: string;
}

export interface LinkedLocalExport {
  readonly local: string;
  readonly exported: string;
}

export interface LinkedImportRequirement {
  readonly specifier: string;
  readonly imported: string;
}

export interface LinkedImportBinding extends LinkedImportRequirement {
  readonly local: string;
}

export interface LinkedNamespaceReexport {
  readonly specifier: string;
  readonly exported: string;
}

export interface LinkedExports {
  readonly explicitNames: ReadonlySet<string>;
  readonly localExports: readonly LinkedLocalExport[];
  readonly importBindings: readonly LinkedImportBinding[];
  readonly importRequirements: readonly LinkedImportRequirement[];
  readonly namedReexports: readonly LinkedNamedReexport[];
  readonly namespaceReexports: readonly LinkedNamespaceReexport[];
  readonly starSpecifiers: readonly string[];
}

export interface EsmDeclarationPlan {
  readonly edits: EsmEdit[];
  readonly importedBindings: Map<string, EsmImportBinding>;
  readonly staticImports: readonly string[];
  readonly hasTopLevelAwait: boolean;
  readonly linkedExports: LinkedExports;
  readonly instantiationBody: string;
  readonly needsGeneratorInstantiation: boolean;
}

type AllocateGeneratedName = (base: string) => string;

/** Defines the export `name` as a read of `value`, both expressions: no frame of a stack ({@link EXPORT_READ}). */
const defineExport = (helpers: TransformHelperNames, name: string, value: string): string =>
  `${helpers.runtimeObject}.defineProperty(${helpers.slots}, ${name}, { configurable: true, enumerable: true, get: { "${EXPORT_READ}": () => ${value} }["${EXPORT_READ}"] });`;

/**
 * Plans all top-level import/export declarations in one pass. The caller owns
 * lexical reference rewrites; this module owns declaration instrumentation and
 * the loader's matching link/instantiation metadata.
 */
export function planEsmDeclarations(
  program: Program,
  source: string,
  helpers: TransformHelperNames,
  allocateName: AllocateGeneratedName,
): EsmDeclarationPlan {
  const edits: EsmEdit[] = [];
  const staticImports = new Set<string>();
  const explicitExportNames = new Set<string>();
  const localExports: LinkedLocalExport[] = [];
  const importRequirements: LinkedImportRequirement[] = [];
  const linkedImportBindings: LinkedImportBinding[] = [];
  const namedReexports: LinkedNamedReexport[] = [];
  const namespaceReexports: LinkedNamespaceReexport[] = [];
  const starSpecifiers: string[] = [];
  const instantiationImports: string[] = [];
  /** `export default function () {}`: hoisted under a name of ours, named `default` before it can run. */
  const anonymousDefault: string[] = [];
  const hoistedModuleBindings = moduleVarBindings(program);
  const importedBindings = new Map<string, EsmImportBinding>();
  let importCounter = 0;
  let previousLiteral = false;

  for (const node of program.body) {
    const literal = isLiteralExport(node);
    const continuesRun = previousLiteral && literal;
    previousLiteral = literal;
    collectHoistedDeclaration(node, hoistedModuleBindings);
    if (node.type === 'ImportDeclaration') {
      if (isFileAttributeImport(node)) {
        handleFileImport(node, allocateName(`__file${importCounter++}`), edits, helpers);
      } else {
        const ns = allocateName(`__m${importCounter++}`);
        handleImportDeclaration(node, ns, edits, importedBindings);
        const sourceLit = literalString(node.source.value);
        instantiationImports.push(
          `const ${ns} = () => ${helpers.importStatic}(${stringLiteral(sourceLit)});`,
        );
        staticImports.add(sourceLit);
        collectImportLinks(node, sourceLit, importRequirements, linkedImportBindings);
      }
      continue;
    }

    if (node.type === 'ExportNamedDeclaration') {
      const sourceLit = node.source ? literalString(node.source.value) : null;
      collectNamedExportLinks(node, sourceLit, explicitExportNames, localExports, namedReexports);
      if (sourceLit !== null) {
        const ns = allocateName(`__m${importCounter++}`);
        handleReExportNamed(node, ns, edits, sourceLit, helpers);
        staticImports.add(sourceLit);
      } else if (continuesRun) {
        // Instantiation installed live slot getters. Keep the first refresh after guest code
        // (it may have changed the namespace), then no guest can observe another until the run ends.
        exportAround(node, node.declaration, edits, '', ';');
      } else {
        handleExportNamed(node, edits, importedBindings, helpers);
      }
      continue;
    }

    if (node.type === 'ExportDefaultDeclaration') {
      explicitExportNames.add('default');
      const declaration = node.declaration;
      const anonymousName =
        declaration.type === 'FunctionDeclaration' && !declaration.id
          ? allocateName('__default')
          : undefined;
      if (anonymousName) anonymousDefault.push(anonymousName);
      const local =
        declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration'
          ? (declaration.id?.name ?? anonymousName ?? '*default*')
          : '*default*';
      if (declaration.type === 'FunctionDeclaration') hoistedModuleBindings.add(local);
      localExports.push({ local, exported: 'default' });
      handleExportDefault(node, edits, source, helpers, anonymousName);
      continue;
    }

    if (node.type === 'ExportAllDeclaration') {
      const ns = allocateName(`__m${importCounter++}`);
      const sourceLit = literalString(node.source.value);
      handleExportAll(node, ns, edits, sourceLit, helpers);
      staticImports.add(sourceLit);
      if (node.exported) {
        const exported = exportName(node.exported);
        explicitExportNames.add(exported);
        namespaceReexports.push({ specifier: sourceLit, exported });
      } else {
        starSpecifiers.push(sourceLit);
      }
    }
  }

  const instantiationBody = [
    ...instantiationImports,
    ...anonymousDefault.map(
      (name) =>
        `${helpers.runtimeObject}.defineProperty(${name}, "name", { __proto__: null, value: "default" });`,
    ),
    ...localExports
      .filter(
        (binding) =>
          binding.local !== '*default*' &&
          !linkedImportBindings.some((imported) => imported.local === binding.local),
      )
      .map((binding) => defineExport(helpers, stringLiteral(binding.exported), binding.local)),
  ].join(' ');

  return {
    edits,
    importedBindings,
    staticImports: [...staticImports],
    hasTopLevelAwait: programHasTopLevelAwait(program),
    linkedExports: {
      explicitNames: explicitExportNames,
      localExports,
      importBindings: linkedImportBindings,
      importRequirements,
      namedReexports,
      namespaceReexports,
      starSpecifiers,
    },
    instantiationBody,
    needsGeneratorInstantiation: localExports.some((binding) =>
      hoistedModuleBindings.has(binding.local),
    ),
  };
}

/** Where V8 places the read in `renderImportBinding`'s text: behind the namespace call. */
export const importBindingRead = (binding: EsmImportBinding, text: string): number =>
  text.lastIndexOf(`${binding.ns}()`) + binding.ns.length + 2;

/** `callee`: `(0, …)`, a call through it passes no receiver, as a call of the binding does. */
export function renderImportBinding(binding: EsmImportBinding, callee = false): string {
  const open = callee ? '(0, ' : '(';
  if (binding.imported === '*') return `${open}${binding.ns}())`;
  if (binding.imported === 'default') return `${open}${binding.ns}().default)`;
  if (/^[A-Za-z_$][\w$]*$/.test(binding.imported)) {
    return `${open}${binding.ns}().${binding.imported})`;
  }
  return `${open}${binding.ns}()[${stringLiteral(binding.imported)}])`;
}

function collectHoistedDeclaration(node: Program['body'][number], names: Set<string>): void {
  if (node.type === 'FunctionDeclaration' && node.id) {
    names.add(node.id.name);
  } else if (node.type === 'VariableDeclaration' && node.kind === 'var') {
    for (const name of collectDeclarationNames(node)) names.add(name);
  } else if (node.type === 'ExportNamedDeclaration' && node.declaration) {
    if (node.declaration.type === 'FunctionDeclaration' && node.declaration.id) {
      names.add(node.declaration.id.name);
    } else if (node.declaration.type === 'VariableDeclaration' && node.declaration.kind === 'var') {
      for (const name of collectDeclarationNames(node.declaration)) names.add(name);
    }
  }
}

function collectImportLinks(
  node: ImportDeclaration,
  sourceLit: string,
  requirements: LinkedImportRequirement[],
  bindings: LinkedImportBinding[],
): void {
  for (const specifier of node.specifiers) {
    if (specifier.type === 'ImportNamespaceSpecifier') {
      bindings.push({ specifier: sourceLit, imported: '*', local: specifier.local.name });
      continue;
    }
    const imported =
      specifier.type === 'ImportDefaultSpecifier'
        ? 'default'
        : specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : String(specifier.imported.value ?? '');
    requirements.push({ specifier: sourceLit, imported });
    bindings.push({ specifier: sourceLit, imported, local: specifier.local.name });
  }
}

function collectNamedExportLinks(
  node: ExportNamedDeclaration,
  sourceLit: string | null,
  explicitNames: Set<string>,
  localExports: LinkedLocalExport[],
  namedReexports: LinkedNamedReexport[],
): void {
  if (node.declaration) {
    for (const name of collectDeclarationNames(node.declaration)) {
      explicitNames.add(name);
      localExports.push({ local: name, exported: name });
    }
  }
  for (const specifier of node.specifiers) {
    const exported = exportName(specifier.exported);
    explicitNames.add(exported);
    const local = exportName(specifier.local);
    if (sourceLit !== null) {
      namedReexports.push({ specifier: sourceLit, imported: local, exported });
    } else {
      localExports.push({ local, exported });
    }
  }
}

/**
 * Detect evaluation-time await without mistaking a nested function body for
 * module TLA. Class heritage, computed keys, static fields, and static blocks
 * execute while the class definition is evaluated and therefore remain in the
 * walk; method bodies and instance-field initializers do not.
 */
function programHasTopLevelAwait(program: Program): boolean {
  let found = false;

  const visit = (value: unknown): void => {
    if (found || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }

    const node = value as AnyNodeShape;
    if (typeof node.type !== 'string') return;
    if (node.type === 'AwaitExpression') {
      found = true;
      return;
    }
    if (node.type === 'ForOfStatement' && node.await === true) {
      found = true;
      return;
    }
    if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression'
    ) {
      return;
    }
    if (node.type === 'MethodDefinition') {
      if (node.computed === true) visit(node.key);
      return;
    }
    if (node.type === 'PropertyDefinition' || node.type === 'FieldDefinition') {
      if (node.computed === true) visit(node.key);
      if (node.static === true) visit(node.value);
      return;
    }

    visitChildren(node, visit);
  };

  visit(program);
  return found;
}

function moduleVarBindings(program: Program): Set<string> {
  const names = new Set<string>();
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    const node = value as AnyNodeShape;
    if (typeof node.type !== 'string') return;
    if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression' ||
      node.type === 'ClassDeclaration' ||
      node.type === 'ClassExpression'
    ) {
      return;
    }
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      for (const name of collectDeclarationNames(node as unknown as VariableDeclaration)) {
        names.add(name);
      }
      return;
    }
    visitChildren(node, visit);
  };
  visit(program.body);
  return names;
}

interface AnyNodeShape {
  readonly type: string;
  readonly [key: string]: unknown;
}

function visitChildren(node: AnyNodeShape, visit: (value: unknown) => void): void {
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') {
      continue;
    }
    visit(node[key]);
  }
}

function isFileAttributeImport(node: ImportDeclaration): boolean {
  const attrs = node.attributes;
  if (!attrs) return false;
  for (const attr of attrs) {
    const key = attr.key.type === 'Identifier' ? attr.key.name : String(attr.key.value ?? '');
    if (key === 'type' && attr.value.value === 'file') return true;
  }
  return false;
}

function handleFileImport(
  node: ImportDeclaration,
  assetVar: string,
  edits: EsmEdit[],
  helpers: TransformHelperNames,
): void {
  const spec = literalString(node.source.value);
  const lines: string[] = [`const ${assetVar} = ${helpers.assetPath}(${stringLiteral(spec)});`];
  for (const specifier of node.specifiers) {
    if (specifier.type === 'ImportDefaultSpecifier') {
      lines.push(`const ${specifier.local.name} = ${assetVar};`);
    } else if (specifier.type === 'ImportNamespaceSpecifier') {
      lines.push(`const ${specifier.local.name} = { default: ${assetVar} };`);
    }
  }
  edits.push({ start: node.start, end: node.end, text: lines.join(' ') });
}

function handleImportDeclaration(
  node: ImportDeclaration,
  ns: string,
  edits: EsmEdit[],
  importedBindings: Map<string, EsmImportBinding>,
): void {
  const spec = literalString(node.source.value);
  for (const specifier of node.specifiers) {
    if (specifier.type === 'ImportDefaultSpecifier') {
      importedBindings.set(specifier.local.name, { ns, imported: 'default', specifier: spec });
    } else if (specifier.type === 'ImportNamespaceSpecifier') {
      importedBindings.set(specifier.local.name, { ns, imported: '*', specifier: spec });
    } else {
      const imported =
        specifier.imported.type === 'Identifier'
          ? specifier.imported.name
          : String(specifier.imported.value ?? '');
      importedBindings.set(specifier.local.name, { ns, imported, specifier: spec });
    }
  }
  // The `;` keeps the statements around it apart where neither has one.
  edits.push({ start: node.start, end: node.end, text: ';' });
}

function handleReExportNamed(
  node: ExportNamedDeclaration,
  ns: string,
  edits: EsmEdit[],
  sourceLit: string,
  helpers: TransformHelperNames,
): void {
  const lines: string[] = [`{ const ${ns} = ${helpers.importStatic}(${stringLiteral(sourceLit)});`];
  for (const specifier of node.specifiers) {
    const exported = exportName(specifier.exported);
    const local = exportName(specifier.local);
    lines.push(defineExport(helpers, stringLiteral(exported), `${ns}[${stringLiteral(local)}]`));
  }
  lines.push(`${helpers.rebuildExports}(); }`);
  edits.push({ start: node.start, end: node.end, text: lines.join(' ') });
}

function isLiteralExport(
  node: Program['body'][number],
): node is ExportNamedDeclaration & { declaration: VariableDeclaration } {
  if (node.type !== 'ExportNamedDeclaration' || node.declaration?.type !== 'VariableDeclaration')
    return false;
  const { kind, declarations } = node.declaration;
  if (kind !== 'var' && kind !== 'let' && kind !== 'const') return false;
  for (const { id, init } of declarations) {
    if (id.type !== 'Identifier' || init?.type !== 'Literal') return false;
  }
  return true;
}

function handleExportNamed(
  node: ExportNamedDeclaration,
  edits: EsmEdit[],
  imports: Map<string, EsmImportBinding>,
  helpers: TransformHelperNames,
): void {
  if (node.declaration) {
    const declaration = node.declaration;
    const trailing: string[] = [];
    for (const name of collectDeclarationNames(declaration)) {
      trailing.push(defineExport(helpers, stringLiteral(name), name));
    }
    trailing.push(`${helpers.rebuildExports}();`);
    exportAround(node, declaration, edits, '', `;${trailing.join(' ')}`);
    return;
  }

  const lines: string[] = [];
  for (const specifier of node.specifiers) {
    const exported = exportName(specifier.exported);
    const local = exportName(specifier.local);
    const imported = imports.get(local);
    const reference = imported ? renderImportBinding(imported) : local;
    lines.push(defineExport(helpers, stringLiteral(exported), reference));
  }
  lines.push(`${helpers.rebuildExports}();`);
  edits.push({ start: node.start, end: node.end, text: lines.join(' ') });
}

function handleExportDefault(
  node: ExportDefaultDeclaration,
  edits: EsmEdit[],
  source: string,
  helpers: TransformHelperNames,
  anonymousName?: string,
): void {
  const declaration = node.declaration;
  const name =
    declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration'
      ? (declaration.id?.name ?? anonymousName)
      : undefined;
  if (name !== undefined) {
    exportAround(
      node,
      declaration,
      edits,
      '',
      `;${helpers.slots}.default = ${name}; ${helpers.rebuildExports}();`,
    );
    if (name !== anonymousName || declaration.type !== 'FunctionDeclaration') return;
    // The name after `async`, `function`, `*`.
    let end = declaration.start;
    if (declaration.async) end = skipTrivia(source, end + 'async'.length);
    end += 'function'.length;
    if (declaration.generator) end = skipTrivia(source, end) + 1;
    edits.push({ start: declaration.start, end, open: '', close: ` ${name}` });
    return;
  }
  // As a property's value: an anonymous function or class is named by it, `default`.
  const named =
    /^(?:ArrowFunction|Function|Class)Expression$|^ClassDeclaration$/.test(declaration.type) &&
    !(declaration as { id?: unknown }).id;
  exportAround(
    node,
    declaration,
    edits,
    `${helpers.slots}.default = (${named ? '{ default: (' : ''}`,
    `${named ? ') }).default' : ')'}; ${helpers.rebuildExports}();`,
  );
}

/**
 * An export's own text before and after its declaration removed; `open`/`close` around the
 * declaration, so any edit inside it (an await-site marker ending with it) stays inside.
 */
function exportAround(
  node: Node,
  declaration: Node,
  edits: EsmEdit[],
  open: string,
  close: string,
): void {
  edits.push({ start: node.start, end: declaration.start, text: '' });
  edits.push({ start: declaration.start, end: declaration.end, open, close });
  if (declaration.end < node.end) edits.push({ start: declaration.end, end: node.end, text: '' });
}

function handleExportAll(
  node: ExportAllDeclaration,
  ns: string,
  edits: EsmEdit[],
  sourceLit: string,
  helpers: TransformHelperNames,
): void {
  if (node.exported) {
    const exportedName = exportName(node.exported);
    const text = `{ const ${ns} = ${helpers.importStatic}(${stringLiteral(sourceLit)}); ${defineExport(helpers, stringLiteral(exportedName), ns)} ${helpers.rebuildExports}(); }`;
    edits.push({ start: node.start, end: node.end, text });
    return;
  }
  const text = `{ const ${ns} = ${helpers.importStatic}(${stringLiteral(sourceLit)}); for (const __k of ${helpers.runtimeObject}.keys(${ns})) if (__k !== 'default' && !${helpers.runtimeObject}.prototype.hasOwnProperty.call(${helpers.slots}, __k)) ${defineExport(helpers, '__k', `${ns}[__k]`)} ${helpers.rebuildExports}(); }`;
  edits.push({ start: node.start, end: node.end, text });
}

function collectDeclarationNames(declaration: Node): string[] {
  const names: string[] = [];
  if (declaration.type === 'FunctionDeclaration' || declaration.type === 'ClassDeclaration') {
    const id = (declaration as { id?: Identifier | null }).id;
    if (id) names.push(id.name);
    return names;
  }
  if (declaration.type === 'VariableDeclaration') {
    const variable = declaration as unknown as { declarations: { id: Pattern }[] };
    for (const declarator of variable.declarations) collectPatternNames(declarator.id, names);
  }
  return names;
}

function collectPatternNames(pattern: Pattern, names: string[]): void {
  switch (pattern.type) {
    case 'Identifier':
      names.push(pattern.name);
      return;
    case 'ObjectPattern':
      for (const property of (pattern as ObjectPattern).properties) {
        if (property.type === 'RestElement') collectPatternNames(property.argument, names);
        else collectPatternNames(property.value, names);
      }
      return;
    case 'ArrayPattern':
      for (const element of (pattern as ArrayPattern).elements) {
        if (element) collectPatternNames(element, names);
      }
      return;
    case 'RestElement':
      collectPatternNames((pattern as RestElement).argument, names);
      return;
    case 'AssignmentPattern':
      collectPatternNames((pattern as AssignmentPattern).left, names);
      return;
    default:
      return;
  }
}

function exportName(node: Identifier | Literal): string {
  return node.type === 'Identifier' ? node.name : String(node.value ?? '');
}

function literalString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('expected string literal');
  return value;
}
