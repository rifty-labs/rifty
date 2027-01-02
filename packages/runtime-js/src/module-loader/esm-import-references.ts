/**
 * References to imported names in an ES module body (ADR-0009): each identifier that resolves to
 * an import binding is replaced by its namespace access (a callee or tag by one with no receiver).
 * Also `import.meta` and `import(…)` → their generated helpers. Every edit replaces source text.
 *
 * Resolution follows ECMA-262 for module (strict) code, tracking only the names a module
 * imports — an import binding lives in the module scope, so any declaration of its name in an
 * inner scope shadows it there:
 * - FunctionDeclarationInstantiation: a function expression's own name; the parameter scope
 *   (every BoundNames of FormalParameters, so a default reading a later parameter meets its TDZ,
 *   not the import); the body's VarDeclaredNames (`var` at any statement depth, nested functions
 *   excluded) and LexicallyDeclaredNames, after the parameter expressions (§10.2.11 steps 27-28:
 *   a separate var environment when parameters have expressions).
 * - ClassStaticBlockDefinitionEvaluation: the same var/lexical names for a static block.
 * - BlockDeclarationInstantiation (blocks, `switch` case blocks): let/const/class and, strict code
 *   having no Annex B.3.3, function declarations stay in their block.
 * - ForStatement / ForIn/OfHeadEvaluation: let/const heads scope test, update and body; a
 *   for-in/of head's expression sees its bindings in TDZ.
 * - CatchClauseEvaluation: the parameter's names, then the block.
 * - ClassDefinitionEvaluation: the class name in heritage and body.
 * Module-scope declarations of an imported name are early errors (acorn rejects them).
 */
import type {
  Function as AcornFunction,
  ArrayPattern,
  CatchClause,
  ClassDeclaration,
  ClassExpression,
  ForInStatement,
  ForOfStatement,
  ForStatement,
  Identifier,
  ImportExpression,
  MemberExpression,
  MetaProperty,
  ObjectPattern,
  Pattern,
  Program,
  Property,
  SwitchStatement,
  VariableDeclaration,
} from 'acorn';
import { rewriteDirectEvalImportArgument } from './direct-eval-import.ts';
import {
  type EsmImportBinding as ImportBinding,
  type TransformHelperNames,
  importBindingRead,
  renderImportBinding,
} from './esm-declaration-plan.ts';
import type { EsmReplacement } from './esm-edits.ts';
import { skipTrivia } from './source-trivia.ts';

interface AnyNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [k: string]: unknown;
}

interface Ctx {
  readonly source: string;
  readonly imports: ReadonlyMap<string, ImportBinding>;
  readonly edits: EsmReplacement[];
  readonly helpers: TransformHelperNames;
  /** Inner scopes binding an imported name, innermost last (module scope: the imports). */
  readonly scopes: Set<string>[];
  /**
   * Starts of expression statements in a statement list: a rewrite there starting with `(` would
   * continue a previous line that has no `;` (ASI), so it gets one.
   */
  readonly listStatementStarts: Set<number>;
}

/**
 * The rewrites of `program`. Declarations the declaration plan rewrites whole (imports,
 * re-exports, `export { … }`) are not walked.
 */
export function collectImportReferenceRewrites(
  program: Program,
  source: string,
  imports: ReadonlyMap<string, ImportBinding>,
  helpers: TransformHelperNames,
): EsmReplacement[] {
  const edits: EsmReplacement[] = [];
  walk(program, { source, imports, edits, helpers, scopes: [], listStatementStarts: new Set() });
  return edits;
}

// --- scopes ---------------------------------------------------------------------------------

/** Pushes a scope with the imported ones of `names`; false (nothing pushed) when none is. */
function enter(ctx: Ctx, names: readonly string[]): boolean {
  let scope: Set<string> | undefined;
  for (const name of names) {
    if (!ctx.imports.has(name)) continue;
    scope ??= new Set();
    scope.add(name);
  }
  if (!scope) return false;
  ctx.scopes.push(scope);
  return true;
}

function leave(ctx: Ctx, entered: boolean): void {
  if (entered) ctx.scopes.pop();
}

/** The import binding `name` resolves to here, or undefined when a local binding shadows it. */
function importAt(ctx: Ctx, name: string): ImportBinding | undefined {
  const binding = ctx.imports.get(name);
  if (!binding) return undefined;
  for (const scope of ctx.scopes) if (scope.has(name)) return undefined;
  return binding;
}

function patternNames(pattern: Pattern, out: string[]): void {
  switch (pattern.type) {
    case 'Identifier':
      out.push(pattern.name);
      return;
    case 'ObjectPattern':
      for (const p of pattern.properties) patternNames(p.type === 'RestElement' ? p : p.value, out);
      return;
    case 'ArrayPattern':
      for (const el of pattern.elements) if (el) patternNames(el, out);
      return;
    case 'RestElement':
      patternNames(pattern.argument, out);
      return;
    case 'AssignmentPattern':
      patternNames(pattern.left, out);
      return;
    default:
      return;
  }
}

function declarationNames(decl: VariableDeclaration, out: string[]): void {
  for (const d of decl.declarations) patternNames(d.id, out);
}

/** LexicallyDeclaredNames of a statement list (strict: function declarations included). */
function lexicalNames(list: readonly AnyNode[], out: string[]): string[] {
  for (const stmt of list) {
    if (stmt.type === 'VariableDeclaration') {
      const decl = stmt as unknown as VariableDeclaration;
      if (decl.kind !== 'var') declarationNames(decl, out);
    } else if (stmt.type === 'FunctionDeclaration' || stmt.type === 'ClassDeclaration') {
      const id = (stmt as unknown as { id: Identifier | null }).id;
      if (id) out.push(id.name);
    }
  }
  return out;
}

/** VarDeclaredNames of a statement: `var` at any statement depth, nested functions excluded. */
function varNames(stmt: AnyNode | null | undefined, out: string[]): void {
  if (!stmt) return;
  const n = stmt as AnyNode & Record<string, AnyNode | AnyNode[] | null>;
  switch (stmt.type) {
    case 'VariableDeclaration':
      if ((stmt as unknown as VariableDeclaration).kind === 'var')
        declarationNames(stmt as unknown as VariableDeclaration, out);
      return;
    case 'BlockStatement':
      for (const s of n.body as AnyNode[]) varNames(s, out);
      return;
    case 'IfStatement':
      varNames(n.consequent as AnyNode, out);
      varNames(n.alternate as AnyNode | null, out);
      return;
    case 'ForStatement':
      varNames(n.init as AnyNode | null, out);
      varNames(n.body as AnyNode, out);
      return;
    case 'ForInStatement':
    case 'ForOfStatement':
      varNames(n.left as AnyNode, out);
      varNames(n.body as AnyNode, out);
      return;
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'LabeledStatement':
      varNames(n.body as AnyNode, out);
      return;
    case 'TryStatement':
      varNames(n.block as AnyNode, out);
      varNames((n.handler as AnyNode | null)?.body as AnyNode | undefined, out);
      varNames(n.finalizer as AnyNode | null, out);
      return;
    case 'SwitchStatement':
      for (const c of n.cases as AnyNode[])
        for (const s of c.consequent as AnyNode[]) varNames(s, out);
      return;
    default:
      return;
  }
}

/** Names a function body or static block binds: its VarDeclaredNames and LexicallyDeclaredNames. */
function bodyNames(list: readonly AnyNode[]): string[] {
  const out = lexicalNames(list, []);
  for (const stmt of list) varNames(stmt, out);
  return out;
}

// --- edits ----------------------------------------------------------------------------------

/**
 * Replaces `[start, end)` (never an insertion: each edit replaces source text). `called`: `text`
 * ends in the parenthesis of the binding's call.
 */
function emit(
  ctx: Ctx,
  start: number,
  end: number,
  text: string,
  binding?: ImportBinding,
  called = false,
): void {
  // The first rewrite at a statement start that opens with `(` gets the `;` ASI would have put
  // before the original name.
  const asi = text.startsWith('(') && ctx.listStatementStarts.delete(start) ? ';' : '';
  const full = asi + text;
  if (!binding) {
    ctx.edits.push({ start, end, text: full });
    return;
  }
  const read = importBindingRead(binding, full);
  ctx.edits.push(
    called
      ? { start, end, text: full, read, call: full.length - 1 }
      : { start, end, text: full, read },
  );
}

/** `{ x }` (literal or pattern) of an import: the key kept, the value its access. */
function shorthandText(name: string, binding: ImportBinding): string {
  // `["__proto__"]`: an own property, not the prototype.
  const key = name === '__proto__' ? '["__proto__"]' : name;
  return `${key}: ${renderImportBinding(binding)}`;
}

// --- walk -----------------------------------------------------------------------------------

function walkStatements(list: readonly AnyNode[], ctx: Ctx): void {
  const trackStarts = ctx.imports.size > 0;
  for (let i = 0; i < list.length; i++) {
    const child = list[i]!;
    if (trackStarts && child.type === 'ExpressionStatement')
      ctx.listStatementStarts.add(child.start);
    walk(child, ctx);
  }
}

function walk(node: unknown, ctx: Ctx): void {
  if (!node || typeof node !== 'object') return;
  const n = node as AnyNode;
  if (typeof n.type !== 'string') return;

  switch (n.type) {
    case 'Program':
      walkStatements(n.body as AnyNode[], ctx);
      return;

    case 'BlockStatement': {
      const body = n.body as AnyNode[];
      const entered = ctx.imports.size > 0 ? enter(ctx, lexicalNames(body, [])) : false;
      walkStatements(body, ctx);
      leave(ctx, entered);
      return;
    }

    case 'StaticBlock': {
      const body = n.body as AnyNode[];
      const entered = ctx.imports.size > 0 ? enter(ctx, bodyNames(body)) : false;
      walkStatements(body, ctx);
      leave(ctx, entered);
      return;
    }

    case 'SwitchStatement': {
      const sw = n as unknown as SwitchStatement;
      walk(sw.discriminant, ctx);
      const cases = sw.cases as unknown as AnyNode[];
      let entered = false;
      if (ctx.imports.size > 0) {
        const names: string[] = [];
        for (let i = 0; i < cases.length; i++)
          lexicalNames(cases[i]!.consequent as AnyNode[], names);
        entered = enter(ctx, names);
      }
      for (let i = 0; i < cases.length; i++) {
        const c = cases[i]!;
        walk(c.test, ctx);
        walkStatements(c.consequent as AnyNode[], ctx);
      }
      leave(ctx, entered);
      return;
    }

    case 'ForStatement': {
      const fs = n as unknown as ForStatement;
      const init = fs.init as unknown as AnyNode | null;
      const entered = ctx.imports.size > 0 && init ? enter(ctx, lexicalNames([init], [])) : false;
      walk(init, ctx);
      walk(fs.test, ctx);
      walk(fs.update, ctx);
      walk(fs.body, ctx);
      leave(ctx, entered);
      return;
    }

    case 'ForInStatement':
    case 'ForOfStatement': {
      const fs = n as unknown as ForInStatement | ForOfStatement;
      const left = fs.left as unknown as AnyNode;
      const entered = ctx.imports.size > 0 ? enter(ctx, lexicalNames([left], [])) : false;
      walk(fs.right, ctx);
      if (left.type === 'VariableDeclaration') walk(left, ctx);
      else walkTarget(fs.left as Pattern, ctx);
      walk(fs.body, ctx);
      leave(ctx, entered);
      return;
    }

    case 'CatchClause': {
      const cc = n as unknown as CatchClause;
      let entered = false;
      if (ctx.imports.size > 0 && cc.param) {
        const names: string[] = [];
        patternNames(cc.param, names);
        entered = enter(ctx, names);
      }
      if (cc.param) walkPatternExpressions(cc.param, ctx);
      walk(cc.body, ctx);
      leave(ctx, entered);
      return;
    }

    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      walkFunction(n as unknown as AcornFunction, ctx);
      return;

    case 'ClassDeclaration':
    case 'ClassExpression': {
      const c = n as unknown as ClassDeclaration | ClassExpression;
      const entered = ctx.imports.size > 0 && c.id ? enter(ctx, [c.id.name]) : false;
      walk(c.superClass, ctx);
      walk(c.body, ctx);
      leave(ctx, entered);
      return;
    }

    case 'VariableDeclaration': {
      const decls = (n as unknown as VariableDeclaration).declarations;
      for (let i = 0; i < decls.length; i++) {
        const d = decls[i]!;
        walkPatternExpressions(d.id, ctx);
        walk(d.init, ctx);
      }
      return;
    }

    case 'AssignmentExpression':
      walkTarget(n.left as Pattern, ctx);
      walk(n.right, ctx);
      return;

    case 'Identifier': {
      const id = n as unknown as Identifier;
      const binding = importAt(ctx, id.name);
      if (binding) emit(ctx, id.start, id.end, renderImportBinding(binding), binding);
      return;
    }

    case 'Property': {
      // Object literal (patterns go through `walkTarget`).
      const p = n as unknown as Property;
      if (p.computed) walk(p.key, ctx);
      const binding =
        p.shorthand && p.value.type === 'Identifier' ? importAt(ctx, p.value.name) : undefined;
      if (binding) {
        const id = p.value as Identifier;
        emit(ctx, id.start, id.end, shorthandText(id.name, binding), binding);
      } else walk(p.value, ctx);
      return;
    }

    case 'MemberExpression': {
      const me = n as unknown as MemberExpression;
      walk(me.object, ctx);
      if (me.computed) walk(me.property, ctx);
      return;
    }

    case 'MethodDefinition':
    case 'PropertyDefinition':
      if (n.computed === true) walk(n.key, ctx);
      walk(n.value, ctx);
      return;

    case 'LabeledStatement':
      walk(n.body, ctx);
      return;

    case 'MetaProperty': {
      const mp = n as unknown as MetaProperty;
      if (mp.meta.name === 'import' && mp.property.name === 'meta') {
        emit(ctx, mp.start, mp.end, ctx.helpers.importMeta);
      }
      return;
    }

    case 'ImportExpression': {
      const ie = n as unknown as ImportExpression;
      emit(ctx, ie.start, ie.start + 'import'.length, ctx.helpers.dynamicImport);
      walk(ie.source, ctx);
      walk(ie.options, ctx);
      return;
    }

    case 'CallExpression': {
      const call = n as unknown as { callee: AnyNode; arguments: AnyNode[]; optional?: boolean };
      // Module code is strict: `eval` cannot be bound, so a call of `eval` is a direct eval.
      const isDirectEval =
        call.optional !== true &&
        call.callee.type === 'Identifier' &&
        (call.callee as unknown as Identifier).name === 'eval';
      const replacement = isDirectEval
        ? rewriteDirectEvalImportArgument(call.arguments[0], ctx.helpers.dynamicImport)
        : null;
      walkCallee(call.callee, ctx);
      const args = call.arguments;
      for (let i = 0; i < args.length; i++) {
        const argument = args[i]!;
        if (i === 0 && replacement !== null) emit(ctx, argument.start, argument.end, replacement);
        else walk(argument, ctx);
      }
      return;
    }

    case 'TaggedTemplateExpression':
      walkCallee(n.tag as AnyNode, ctx);
      walk(n.quasi, ctx);
      return;

    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
      // Rewritten whole by the declaration plan.
      return;

    case 'ExportNamedDeclaration':
      // A re-export is rewritten whole; `export { a }` already has its getter edits.
      if (!n.source) walk(n.declaration, ctx);
      return;

    case 'ExportDefaultDeclaration':
      walk(n.declaration, ctx);
      return;

    case 'ExpressionStatement':
    case 'ChainExpression':
    case 'ParenthesizedExpression':
      walk(n.expression, ctx);
      return;

    case 'BinaryExpression':
    case 'LogicalExpression':
    case 'AssignmentPattern':
      walk(n.left, ctx);
      walk(n.right, ctx);
      return;

    case 'UnaryExpression':
    case 'UpdateExpression':
    case 'AwaitExpression':
    case 'YieldExpression':
    case 'ReturnStatement':
    case 'ThrowStatement':
    case 'SpreadElement':
    case 'RestElement':
      walk(n.argument, ctx);
      return;

    case 'ConditionalExpression':
    case 'IfStatement':
      walk(n.test, ctx);
      walk(n.consequent, ctx);
      walk(n.alternate, ctx);
      return;

    case 'WhileStatement':
      walk(n.test, ctx);
      walk(n.body, ctx);
      return;

    case 'DoWhileStatement':
      walk(n.body, ctx);
      walk(n.test, ctx);
      return;

    case 'SwitchCase':
      walk(n.test, ctx);
      walkStatements(n.consequent as AnyNode[], ctx);
      return;

    case 'TryStatement':
      walk(n.block, ctx);
      walk(n.handler, ctx);
      walk(n.finalizer, ctx);
      return;

    case 'WithStatement':
      walk(n.object, ctx);
      walk(n.body, ctx);
      return;

    case 'NewExpression': {
      walk(n.callee, ctx);
      const args = n.arguments as AnyNode[];
      for (let i = 0; i < args.length; i++) walk(args[i], ctx);
      return;
    }

    case 'ArrayExpression':
    case 'ArrayPattern': {
      const elements = n.elements as (AnyNode | null)[];
      for (let i = 0; i < elements.length; i++) walk(elements[i], ctx);
      return;
    }

    case 'ObjectExpression':
    case 'ObjectPattern': {
      const properties = n.properties as AnyNode[];
      for (let i = 0; i < properties.length; i++) walk(properties[i], ctx);
      return;
    }

    case 'SequenceExpression':
    case 'TemplateLiteral': {
      const expressions = n.expressions as AnyNode[];
      for (let i = 0; i < expressions.length; i++) walk(expressions[i], ctx);
      return;
    }

    case 'ClassBody': {
      const body = n.body as AnyNode[];
      for (let i = 0; i < body.length; i++) walk(body[i], ctx);
      return;
    }

    case 'BreakStatement':
    case 'ContinueStatement':
    case 'PrivateIdentifier':
    case 'Literal':
    case 'TemplateElement':
    case 'ThisExpression':
    case 'Super':
    case 'DebuggerStatement':
    case 'EmptyStatement':
      return;

    default:
      for (const key of Object.keys(n)) {
        if (key === 'type' || key === 'start' || key === 'end') continue;
        const v = n[key];
        if (Array.isArray(v)) for (const item of v) walk(item, ctx);
        else walk(v, ctx);
      }
  }
}

/** A call's callee or a tag: an import there is called with no receiver. */
function walkCallee(callee: AnyNode, ctx: Ctx): void {
  const binding = callee.type === 'Identifier' ? importAt(ctx, callee.name as string) : undefined;
  if (!binding) {
    walk(callee, ctx);
    return;
  }
  const text = renderImportBinding(binding, true);
  // Node places the call at the name, however far its parenthesis is: they are kept together.
  const next = skipTrivia(ctx.source, callee.end);
  if (ctx.source[next] === '(') emit(ctx, callee.start, next + 1, `${text}(`, binding, true);
  else emit(ctx, callee.start, callee.end, text, binding);
}

function walkFunction(fn: AcornFunction, ctx: Ctx): void {
  const hasImports = ctx.imports.size > 0;
  const ownName =
    hasImports && fn.type === 'FunctionExpression' && fn.id ? enter(ctx, [fn.id.name]) : false;
  let params = false;
  if (hasImports && fn.params.length > 0) {
    const paramNames: string[] = [];
    for (let i = 0; i < fn.params.length; i++) patternNames(fn.params[i]!, paramNames);
    params = enter(ctx, paramNames);
  }
  for (let i = 0; i < fn.params.length; i++) walkPatternExpressions(fn.params[i]!, ctx);
  if (fn.body.type === 'BlockStatement') {
    const body = fn.body.body as unknown as AnyNode[];
    const entered = hasImports ? enter(ctx, bodyNames(body)) : false;
    walkStatements(body, ctx);
    leave(ctx, entered);
  } else {
    walk(fn.body, ctx);
  }
  leave(ctx, params);
  leave(ctx, ownName);
}

/** Default values and computed keys of a binding pattern. */
function walkPatternExpressions(pat: Pattern, ctx: Ctx): void {
  switch (pat.type) {
    case 'ObjectPattern':
      for (const p of pat.properties) {
        if (p.type === 'RestElement') walkPatternExpressions(p.argument, ctx);
        else {
          if (p.computed) walk(p.key, ctx);
          walkPatternExpressions(p.value, ctx);
        }
      }
      return;
    case 'ArrayPattern':
      for (const el of pat.elements) if (el) walkPatternExpressions(el, ctx);
      return;
    case 'RestElement':
      walkPatternExpressions(pat.argument, ctx);
      return;
    case 'AssignmentPattern':
      walkPatternExpressions(pat.left, ctx);
      walk(pat.right, ctx);
      return;
    default:
      return;
  }
}

/** An assignment target: the left of `=`/`op=`, a for-in/of head. */
function walkTarget(target: Pattern, ctx: Ctx): void {
  switch (target.type) {
    case 'ObjectPattern':
      for (const p of (target as ObjectPattern).properties) {
        if (p.type === 'RestElement') {
          walkTarget(p.argument, ctx);
          continue;
        }
        if (p.computed) walk(p.key, ctx);
        const binding =
          p.shorthand && p.key.type === 'Identifier' ? importAt(ctx, p.key.name) : undefined;
        if (!binding) {
          walkTarget(p.value, ctx);
          continue;
        }
        // `{ x }` / `{ x = d }` → `{ x: <access> }` / `{ x: <access> = d }`.
        const key = p.key as Identifier;
        emit(ctx, key.start, key.end, shorthandText(key.name, binding), binding);
        if (p.value.type === 'AssignmentPattern') walk(p.value.right, ctx);
      }
      return;
    case 'ArrayPattern':
      for (const el of (target as ArrayPattern).elements) if (el) walkTarget(el, ctx);
      return;
    case 'RestElement':
      walkTarget(target.argument, ctx);
      return;
    case 'AssignmentPattern':
      walkTarget(target.left, ctx);
      walk(target.right, ctx);
      return;
    default:
      // Identifier (a write renders as a read: `runtime-js/esm-import-binding-write-no-throw`),
      // MemberExpression.
      walk(target, ctx);
  }
}
