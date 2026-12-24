/** Names the nodes of a script declare, for its rewrite (`context-source.ts`). */

import type { AnyNode, FunctionDeclaration, Pattern } from 'acorn';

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

/** `var`-scoped names of a function or script body: `var`, functions, functions in blocks. */
export function hoistedNames(
  statements: readonly AnyNode[],
  add: (name: string, kind: 'var' | 'function' | 'block') => void,
  top = true,
): void {
  for (const node of statements) {
    if (node.type === 'VariableDeclaration') {
      if (node.kind === 'var')
        for (const { id } of node.declarations) boundNames(id, (name) => add(name, 'var'));
    } else if (node.type === 'FunctionDeclaration') {
      if (node.id) add(node.id.name, top ? 'function' : 'block');
    } else if (node.type === 'LabeledStatement') hoistedNames([node.body], add, top);
    else if (node.type !== 'ClassDeclaration' && node.type !== 'ExpressionStatement')
      eachChild(node, (child) => {
        if (NESTED_STATEMENT.test(child.type)) hoistedNames([child], add, false);
      });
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
