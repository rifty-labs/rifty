/** Names the nodes of a script declare or read, for its rewrite (`context-source.ts`). */

import type {
  AnyNode,
  FunctionDeclaration,
  Function as FunctionNode,
  MemberExpression,
  Pattern,
} from 'acorn';

export function eachChild(node: AnyNode, visit: (child: AnyNode) => void): void {
  for (const value of Object.values(node) as unknown[]) {
    if (typeof value !== 'object' || value === null) continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) visit(item);
    } else if (isNode(value)) visit(value);
  }
}

function isNode(value: unknown): value is AnyNode {
  return typeof (value as { type?: unknown } | null)?.type === 'string';
}

export function boundNames(pattern: Pattern, add: (name: string) => void): void {
  switch (pattern.type) {
    case 'Identifier':
      add(pattern.name);
      return;
    case 'ObjectPattern':
      for (const property of pattern.properties)
        boundNames(property.type === 'RestElement' ? property.argument : property.value, add);
      return;
    case 'ArrayPattern':
      for (const element of pattern.elements) if (element) boundNames(element, add);
      return;
    case 'AssignmentPattern':
      boundNames(pattern.left, add);
      return;
    case 'RestElement':
      boundNames(pattern.argument, add);
      return;
  }
}

const NESTED_STATEMENT = /Statement$|^SwitchCase$|^CatchClause$|Declaration$/;

/** The function a statement declares, under its labels. */
export function declaredFunction(statement: AnyNode): FunctionDeclaration | undefined {
  let at = statement;
  while (at.type === 'LabeledStatement') at = at.body;
  return at.type === 'FunctionDeclaration' ? (at as FunctionDeclaration) : undefined;
}

/**
 * `var`-scoped names of a function or script body: `var`, functions, and functions in blocks that
 * Annex B, as V8 has it, hoists: a plain one of sloppy code, no `let` of the name between.
 */
export function hoistedNames(
  statements: readonly AnyNode[],
  strict: boolean,
  add: (name: string, kind: 'var' | 'function' | 'block', node: AnyNode) => void,
  between?: Pick<ReadonlySet<string>, 'has'>,
): void {
  for (const node of statements) {
    if (node.type === 'VariableDeclaration') {
      if (node.kind === 'var')
        for (const { id } of node.declarations) boundNames(id, (name) => add(name, 'var', node));
    } else if (node.type === 'FunctionDeclaration') {
      const { name } = (node as FunctionDeclaration).id;
      if (!between) add(name, 'function', node);
      else if (!strict && isPlain(node) && !between.has(name)) add(name, 'block', node);
    } else if (node.type === 'LabeledStatement') hoistedNames([node.body], strict, add, between);
    else if (node.type !== 'ClassDeclaration' && node.type !== 'ExpressionStatement') {
      const own = new Set<string>();
      blockedNames(node, (name) => own.add(name));
      const inner =
        between && own.size > 0
          ? { has: (name: string) => own.has(name) || between.has(name) }
          : (between ?? own);
      eachChild(node, (child) => {
        if (NESTED_STATEMENT.test(child.type)) hoistedNames([child], strict, add, inner);
      });
    }
  }
}

const isPlain = (node: FunctionNode) => !node.async && !node.generator;

/** The names of a block that no function further in hoists past; a simple `catch` parameter is none. */
function blockedNames(node: AnyNode, add: (name: string) => void): void {
  switch (node.type) {
    case 'CatchClause':
      if (node.param && node.param.type !== 'Identifier') boundNames(node.param, add);
      return;
    case 'ForStatement':
      if (node.init) lexicalNames([node.init], add);
      return;
    case 'ForInStatement':
    case 'ForOfStatement':
      lexicalNames([node.left], add);
      return;
    case 'BlockStatement':
    case 'SwitchStatement': {
      const statements: AnyNode[] =
        node.type === 'BlockStatement'
          ? node.body
          : node.cases.flatMap((clause) => clause.consequent);
      lexicalNames(statements, add);
      for (const statement of statements) {
        const declared = declaredFunction(statement);
        if (declared && !isPlain(declared)) add(declared.id.name);
      }
    }
  }
}

export function lexicalNames(
  statements: readonly AnyNode[],
  add: (name: string, constant: boolean) => void,
): void {
  for (const node of statements) {
    if (node.type === 'ClassDeclaration') {
      if (node.id) add(node.id.name, false);
    } else if (node.type === 'VariableDeclaration' && node.kind !== 'var')
      for (const { id } of node.declarations)
        boundNames(id, (name) => add(name, node.kind !== 'let'));
  }
}

function isFunctionNode(node: AnyNode): boolean {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  );
}

/** A direct `eval` in this function itself; one in a nested function declares there. */
export function callsEval(node: AnyNode): boolean {
  let found = false;
  const visit = (child: AnyNode): void => {
    if (found || isFunctionNode(child)) return;
    if (child.type === 'CallExpression' && child.callee.type === 'Identifier')
      found = child.callee.name === 'eval';
    if (!found) eachChild(child, visit);
  };
  eachChild(node, visit);
  return found;
}

export const isProperty = ({ computed, property }: MemberExpression, name: string): boolean =>
  computed
    ? property.type === 'Literal' && property.value === name
    : property.type === 'Identifier' && property.name === name;
/** `Error.prepareStackTrace`, `globalThis.Error.prepareStackTrace`. */
export const isErrorHook = (node: MemberExpression): boolean =>
  isProperty(node, 'prepareStackTrace') &&
  (node.object.type === 'MemberExpression'
    ? isProperty(node.object, 'Error')
    : node.object.type === 'Identifier' && node.object.name === 'Error');
