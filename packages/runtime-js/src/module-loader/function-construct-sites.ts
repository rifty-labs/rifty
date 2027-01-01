import { primordials } from '@riftydev/io';
import { markOf } from './async-context-rewrite.ts';
import { rewriteDirectEvalImportCallArgument, staticString } from './direct-eval-import.ts';
import type { EsmEdit, EsmReplacement, EsmWrap } from './esm-edits.ts';

/**
 * The rewrites that give a module's runtime-built code its `import()` base (ADR-0171, ADR-0641):
 * `Function` called or constructed in place is renamed to the module's own routed constructor;
 * for a CommonJS module and a constructed function also `import(…)` and the literal text of a
 * direct `eval`. It refuses nothing: a site it does not route runs the realm's `Function`.
 */

const { ArrayPrototypePush } = primordials;
const objectHasOwn = Object.hasOwn;
const functionToken = /\bFunction\b/;

interface SiteNode {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

type SiteMatcher = (node: SiteNode, reflectShadowed: boolean) => unknown;

/**
 * ADR-0171 §Corrections 2026-12-07: exactly the shapes that route `Function` (the contract; a new
 * one only for a real package). Ordered: the first form whose shape a node has names its site
 * (`Reflect.apply` before the generic `.apply`). Each name has a row in CJS and ESM in
 * parity `modules/function-import-base-across-modules` (conformance `function-routed-forms`). Any
 * other `Function` (alias, stored `bind`, passed value, `(0, Function)`) is the realm's.
 */
export const ROUTED_FORMS: readonly (readonly [name: string, site: SiteMatcher])[] = [
  ['Reflect.construct(Function, …)', (n, r) => reflectCall(n, r, 'construct')],
  ['Reflect.apply(Function, …)', (n, r) => reflectCall(n, r, 'apply')],
  ['Function.bind(…).call(…)', (n) => boundObject(memberCall(n, 'call')?.object)],
  ['Function.bind(…).apply(…)', (n) => boundObject(memberCall(n, 'apply')?.object)],
  ['Function.bind(…)(…)', (n) => (n.type === 'CallExpression' ? boundObject(n.callee) : undefined)],
  [
    'new (Function.bind(…))(…)',
    (n) => (n.type === 'NewExpression' ? boundObject(n.callee) : undefined),
  ],
  ['Function.call(…)', (n) => memberCall(n, 'call')?.object],
  ['Function.apply(…)', (n) => memberCall(n, 'apply')?.object],
  ['Function`…`', (n) => (n.type === 'TaggedTemplateExpression' ? n.tag : undefined)],
  ['new Function(…)', (n) => (n.type === 'NewExpression' ? n.callee : undefined)],
  [
    'Function?.(…)',
    (n) => (n.type === 'CallExpression' && n.optional === true ? n.callee : undefined),
  ],
  ['Function(…)', (n) => (n.type === 'CallExpression' ? n.callee : undefined)],
];

/** Cheap superset pre-filter over `ROUTED_FORMS` so non-matching calls skip shadow lookups. */
function mayMatchRoutedForm(node: SiteNode): boolean {
  if (node.type === 'CallExpression') {
    const callee = node.callee as SiteNode | undefined;
    if (callee?.type === 'Identifier') return callee.name === 'Function';
    if (callee?.type === 'CallExpression') return true;
    if (callee?.type === 'MemberExpression' && callee.computed !== true) {
      const method = (callee.property as { name?: unknown }).name;
      if (method !== 'call' && method !== 'apply' && method !== 'construct') return false;
      const obj = callee.object as SiteNode | undefined;
      if (obj?.type === 'Identifier') {
        return (
          (obj.name === 'Function' && method !== 'construct') ||
          (obj.name === 'Reflect' && method !== 'call')
        );
      }
      return obj?.type === 'CallExpression' && method !== 'construct';
    }
    return false;
  }
  if (node.type === 'NewExpression') {
    const callee = node.callee as SiteNode | undefined;
    return (
      (callee?.type === 'Identifier' && callee.name === 'Function') ||
      callee?.type === 'CallExpression'
    );
  }
  if (node.type === 'TaggedTemplateExpression') {
    const tag = node.tag as SiteNode | undefined;
    return tag?.type === 'Identifier' && tag.name === 'Function';
  }
  return false;
}

// Names whose local binding changes a rewrite, as bits: a scope is a number.
const FUNCTION = 1;
const REFLECT = 2;
const EVAL = 4;

function nameBit(name: unknown): number {
  if (name === 'Function') return FUNCTION;
  if (name === 'Reflect') return REFLECT;
  return name === 'eval' ? EVAL : 0;
}

function idBit(id: unknown): number {
  return id ? nameBit((id as { name?: unknown }).name) : 0;
}

function patternBits(pattern: SiteNode | null | undefined): number {
  if (!pattern) return 0;
  let bits = 0;
  switch (pattern.type) {
    case 'Identifier':
      return idBit(pattern);
    case 'ObjectPattern':
      for (const p of pattern.properties as SiteNode[])
        bits |= patternBits(p.type === 'RestElement' ? p : (p.value as SiteNode));
      return bits;
    case 'ArrayPattern':
      for (const element of pattern.elements as (SiteNode | null)[]) bits |= patternBits(element);
      return bits;
    case 'RestElement':
      return patternBits(pattern.argument as SiteNode);
    case 'AssignmentPattern':
      return patternBits(pattern.left as SiteNode);
    default:
      return 0;
  }
}

function declarationBits(node: SiteNode): number {
  let bits = 0;
  for (const d of node.declarations as SiteNode[]) bits |= patternBits(d.id as SiteNode);
  return bits;
}

/** What a statement list declares in its own scope: `let`/`const`/class/function/import names. */
function lexicalBits(list: readonly SiteNode[]): number {
  let bits = 0;
  for (const statement of list) {
    const exported = statement.type.startsWith('Export') ? statement.declaration : undefined;
    const node = (exported as SiteNode | null | undefined) ?? statement;
    if (node.type === 'VariableDeclaration') {
      if (node.kind !== 'var') bits |= declarationBits(node);
    } else if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') {
      bits |= idBit(node.id);
    } else if (node.type === 'ImportDeclaration') {
      for (const s of node.specifiers as SiteNode[]) bits |= idBit(s.local);
    }
  }
  return bits;
}

/** What a statement hoists to its function: `var` at any depth, and sloppy block functions. */
function varBits(node: SiteNode | null | undefined, sloppy: boolean): number {
  if (!node) return 0;
  const each = (list: unknown): number => {
    let bits = 0;
    for (const item of list as SiteNode[]) bits |= varBits(item, sloppy);
    return bits;
  };
  const at = (child: unknown): number => varBits(child as SiteNode | null, sloppy);
  switch (node.type) {
    case 'VariableDeclaration':
      return node.kind === 'var' ? declarationBits(node) : 0;
    case 'FunctionDeclaration':
      return sloppy ? idBit(node.id) : 0;
    case 'ExportNamedDeclaration':
      return at(node.declaration);
    case 'BlockStatement':
      return each(node.body);
    case 'IfStatement':
      return at(node.consequent) | at(node.alternate);
    case 'ForStatement':
      return at(node.init) | at(node.body);
    case 'ForInStatement':
    case 'ForOfStatement':
      return at(node.left) | at(node.body);
    case 'WhileStatement':
    case 'DoWhileStatement':
    case 'LabeledStatement':
    case 'WithStatement':
    case 'CatchClause':
      return at(node.body);
    case 'TryStatement':
      return at(node.block) | at(node.handler) | at(node.finalizer);
    case 'SwitchStatement':
      return each(node.cases);
    case 'SwitchCase':
      return each(node.consequent);
    default:
      return 0;
  }
}

function bodyBits(list: readonly SiteNode[], sloppy: boolean): number {
  let bits = lexicalBits(list);
  for (const statement of list) bits |= varBits(statement, sloppy);
  return bits;
}

export interface RoutingHelpers {
  /** Renames routed `Function` sites to this (same length: later columns stay). */
  readonly functionConstructor?: string;
  /** Renames `import(…)`, and rewrites a direct `eval` of literal text holding one. */
  readonly dynamicImport?: string | undefined;
  /** What `import()` in text a direct `eval` compiles calls; not in a `with`: its object names there. */
  readonly evalImport?: string | undefined;
  /** The source is such a text: its `import(…)` outside a `with` is renamed, no nested `eval`'s. */
  readonly evalText?: boolean;
  /** The source, to rewrite what its `eval` calls compile (`evalWrap`). */
  readonly evalIn?: string | undefined;
  readonly sloppy: boolean;
}

export function collectRoutingEdits(program: unknown, helpers: RoutingHelpers): EsmEdit[] {
  const { functionConstructor, dynamicImport, evalImport, evalText, evalIn, sloppy } = helpers;
  let edits: EsmEdit[] = [];
  let evalMayDeclareFunction = false;
  walk(program, 0, false);
  if (evalMayDeclareFunction) dropRenamesFrom(0);
  return edits;

  /** `bound`: the {@link nameBit}s a scope around `value` declares. */
  function walk(value: unknown, bound: number, inWith: boolean): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, bound, inWith);
      return;
    }
    const node = value as SiteNode;
    if (typeof node.type !== 'string') return;
    let inner = bound;
    let innerWith = inWith;
    switch (node.type) {
      case 'Program':
      case 'StaticBlock':
        inner |= bodyBits(node.body as SiteNode[], sloppy);
        break;
      case 'BlockStatement':
        inner |= lexicalBits(node.body as SiteNode[]);
        break;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        const outerEval = evalMayDeclareFunction;
        evalMayDeclareFunction = false;
        const first = edits.length;
        inner |= idBit(node.id);
        for (const param of node.params as SiteNode[]) inner |= patternBits(param);
        const body = node.body as SiteNode;
        const list = body.type === 'BlockStatement' ? (body.body as SiteNode[]) : [];
        // A default does not see what the body declares.
        walk(node.params, inner, inWith);
        walk(body, inner | bodyBits(list, sloppy), inWith);
        if (evalMayDeclareFunction) dropRenamesFrom(first);
        evalMayDeclareFunction = outerEval;
        return;
      }
      case 'ClassDeclaration':
      case 'ClassExpression':
        inner |= idBit(node.id);
        break;
      case 'CatchClause':
        inner |= patternBits(node.param as SiteNode | null);
        break;
      case 'ForStatement':
        if (node.init) inner |= lexicalBits([node.init as SiteNode]);
        break;
      case 'ForInStatement':
      case 'ForOfStatement':
        inner |= lexicalBits([node.left as SiteNode]);
        break;
      case 'SwitchStatement':
        walk(node.discriminant, bound, inWith);
        for (const c of node.cases as SiteNode[]) inner |= lexicalBits(c.consequent as SiteNode[]);
        walk(node.cases, inner, inWith);
        return;
      case 'WithStatement':
        // The object may hold a `Function`: only running the code tells.
        innerWith = true;
        break;
      case 'ImportExpression':
        if (dynamicImport !== undefined && !(evalText && inWith))
          ArrayPrototypePush(edits, {
            start: node.start,
            end: node.start + 'import'.length,
            text: dynamicImport,
          });
        break;
      case 'CallExpression':
        if (dynamicImport !== undefined && !evalText) {
          const edit = rewriteDirectEvalImportCallArgument(
            node,
            dynamicImport,
            (bound & EVAL) !== 0,
          );
          if (edit !== null) ArrayPrototypePush(edits, edit);
        }
        wrapEvalText(node, bound, inWith);
        if (sloppy && mayDeclareFunction(node)) evalMayDeclareFunction = true;
        routeSite(node, bound, inWith);
        break;
      case 'NewExpression':
      case 'TaggedTemplateExpression':
        routeSite(node, bound, inWith);
        break;
    }
    walkOwn(node, inner, innerWith);
  }

  function walkOwn(node: SiteNode, bound: number, inWith: boolean): void {
    for (const key in node) {
      // Own keys only: a guest's `Object.prototype` may hold anything.
      if (objectHasOwn(node, key)) walk(node[key], bound, inWith);
    }
  }

  /** `Function` in the function just walked may be a `var` its direct `eval` declares. */
  function dropRenamesFrom(first: number): void {
    const kept: EsmEdit[] = [];
    for (let i = 0; i < edits.length; i++) {
      const edit = edits[i] as EsmReplacement;
      if (i < first || edit.text !== functionConstructor) ArrayPrototypePush(kept, edit);
    }
    edits = kept;
  }

  /**
   * `eval(text)` and `(0, eval)(text)`: the text's own async code is rewritten when it runs; a direct
   * one's `import()` too, to the helper it sees, unless the text is literal: that one is known here.
   */
  function wrapEvalText(node: SiteNode, bound: number, inWith: boolean): void {
    if (evalIn === undefined || (bound & EVAL) !== 0) return;
    let callee = node.callee as SiteNode;
    const direct = callee.type === 'Identifier' && node.optional !== true && !inWith;
    if (callee.type === 'SequenceExpression')
      callee = (callee.expressions as SiteNode[]).at(-1) as SiteNode;
    if (callee.type !== 'Identifier' || callee.name !== 'eval') return;
    const argument = (node.arguments as SiteNode[])[0];
    if (argument && argument.type !== 'SpreadElement')
      ArrayPrototypePush(
        edits,
        evalWrap(
          argument,
          evalIn,
          direct && staticString(argument) === undefined ? evalImport : undefined,
        ),
      );
  }

  function routeSite(node: SiteNode, bound: number, inWith: boolean): void {
    if (functionConstructor === undefined || inWith || (bound & FUNCTION) !== 0) return;
    if (!mayMatchRoutedForm(node)) return;
    for (const [, match] of ROUTED_FORMS) {
      const site = match(node, (bound & REFLECT) !== 0) as SiteNode | undefined;
      if (site === undefined) continue;
      if (site.type === 'Identifier' && site.name === 'Function')
        ArrayPrototypePush(edits, { start: site.start, end: site.end, text: functionConstructor });
      return;
    }
  }
}

/** Text a direct or `(0, eval)(…)` eval compiles goes through the rewrite when it runs. */
function evalWrap(argument: SiteNode, source: string, dynamicImport?: string): EsmWrap {
  const mark = markOf(source);
  const { start, end } = argument;
  // A comma operand stays one argument.
  const [open, close] =
    argument.type === 'SequenceExpression' ? [`/*${mark}*/(`, `)/*${mark}*/`] : ['', ''];
  const helper = dynamicImport === undefined ? '' : `/*${mark}*/,"${dynamicImport}"`;
  return { start, end, open: `new(${mark}.e)(${open}`, close: `${close}${helper}).ª` };
}

/** A direct `eval` (a local one too) whose literal text names `Function`: it may declare one. */
function mayDeclareFunction(call: SiteNode): boolean {
  const callee = call.callee as SiteNode;
  if (call.optional === true || callee.type !== 'Identifier' || callee.name !== 'eval')
    return false;
  const text = staticString((call.arguments as unknown[])[0]);
  return text !== undefined && functionToken.test(text);
}

/** `node` is `object.method(…)` (non-computed method): its object. */
function memberCall(node: SiteNode | undefined, method: string): { object: SiteNode } | undefined {
  if (node?.type !== 'CallExpression') return undefined;
  const callee = node.callee as SiteNode;
  if (callee.type !== 'MemberExpression' || callee.computed === true) return undefined;
  if ((callee.property as { name?: unknown }).name !== method) return undefined;
  return { object: callee.object as SiteNode };
}

/** `node` is `X.bind(…)`: `X`. */
function boundObject(node: unknown): unknown {
  return memberCall(node as SiteNode | undefined, 'bind')?.object;
}

function reflectCall(node: SiteNode, reflectShadowed: boolean, method: string): unknown {
  const object = memberCall(node, method)?.object;
  if (reflectShadowed || object?.type !== 'Identifier' || object.name !== 'Reflect')
    return undefined;
  return (node.arguments as unknown[])[0];
}
