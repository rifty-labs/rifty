/** The syntax tree of a rewritten text without the insertions, against the tree of its source. */
import { type Options, parse } from './acorn.ts';

type Tree = Record<string, unknown> & { readonly type: string };
const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && typeof (value as Tree).type === 'string';
const field = (node: unknown, key: string): Tree => (node as Tree)[key] as Tree;
const MARK = /^ª+$/;

/** `ª.w`, `ª?.a`: the member's name. */
function helper(node: Tree): string | undefined {
  const member = node.type === 'ChainExpression' ? field(node, 'expression') : node;
  return member.type === 'MemberExpression' && MARK.test(String(field(member, 'object').name))
    ? String(field(member, 'property').name)
    : undefined;
}
/** `new (ª…)(X, …).ª`: its helper and `X`. */
function wrapped(value: Tree): [name: string, operand: Tree] | undefined {
  const member = value.type === 'ChainExpression' ? field(value, 'expression') : value;
  if (member.type !== 'MemberExpression' || !MARK.test(String(field(member, 'property').name)))
    return undefined;
  const made = field(member, 'object');
  const name = made.type === 'NewExpression' ? helper(field(made, 'callee')) : undefined;
  return name === undefined ? undefined : [name, (made.arguments as Tree[])[0] as Tree];
}
/** `ªc.r;` and the like. */
const marker = (node: Tree | undefined): string | undefined => {
  const member = node?.type === 'ExpressionStatement' ? field(node, 'expression') : undefined;
  return member?.type === 'MemberExpression' && /^ª+c$/.test(String(field(member, 'object').name))
    ? String(field(member, 'property').name)
    : undefined;
};
/** `ªc.d(e);` */
const caught = (node: Tree): boolean => {
  const call = node.type === 'ExpressionStatement' ? field(node, 'expression') : undefined;
  if (call?.type !== 'CallExpression') return false;
  const { object, property } = field(call, 'callee') as unknown as {
    object?: Tree;
    property?: Tree;
  };
  return /^ª+c$/.test(String(object?.name)) && property?.name === 'd';
};
const isBlock = (node: Tree): boolean => node.type === 'BlockStatement';
const declares = (node: Tree, name: RegExp): boolean =>
  node.type === 'VariableDeclaration' &&
  name.test(String(field((node.declarations as Tree[])[0], 'id').name));
/** `throw ªc.o(ªe)`, `ª.o` without a state: the rewrite's own `catch`. */
const tells = (node: Tree): boolean => {
  const [only, more] = field(node, 'handler')?.body
    ? (field(field(node, 'handler'), 'body').body as unknown as Tree[])
    : [];
  const call = !more && only?.type === 'ThrowStatement' ? field(only, 'argument') : undefined;
  if (call?.type !== 'CallExpression') return false;
  const { object, property } = field(call, 'callee') as unknown as { object: Tree; property: Tree };
  const [reason, second] = call.arguments as Tree[];
  return (
    /^ª+c?$/.test(String(object?.name)) &&
    property?.name === 'o' &&
    !second &&
    /^ª+e$/.test(String(reason?.name))
  );
};
/** What a `try` of the rewrite holds: around a body the `catch` that tells, and `finally{ªc.<name>}` alone. */
function guarded(node: Tree | undefined, name: string): Tree[] | undefined {
  if (node?.type !== 'TryStatement' || (name === 'x' ? !tells(node) : node.handler))
    return undefined;
  if (!node.finalizer) return undefined;
  const last = field(node, 'finalizer').body as unknown as Tree[];
  return last.length === 1 && marker(last[0]) === name
    ? (field(node, 'block').body as unknown as Tree[])
    : undefined;
}

function statements(list: readonly Tree[]): Tree[] {
  const kept = list.filter(
    (node) =>
      node.type !== 'EmptyStatement' &&
      marker(node) !== 'r' &&
      !caught(node) &&
      !declares(node, /^ª+g\d+$/),
  );
  const state = kept.findIndex((node) => declares(node, /^ª+c$/));
  // The state, then the guard to the end of the body, or it is no insertion.
  const held = state === kept.length - 2 ? guarded(kept[state + 1], 'x') : undefined;
  if (held) return [...kept.slice(0, state), ...statements(held)];
  // Without a state: a function that never suspends.
  const last = kept[kept.length - 1];
  return last?.type === 'TryStatement' && !last.finalizer && tells(last)
    ? [...kept.slice(0, -1), ...statements(field(last, 'block').body as unknown as Tree[])]
    : kept;
}

/** `sequence`: the source has one here, so its `(0, await x)` is its own. */
function plain(node: Tree, sequence = false): Tree {
  const operand = wrapped(node);
  if (operand) return plain(operand[1], sequence);
  if (node.type === 'CallExpression' && helper(field(node, 'callee')) === 'i')
    return plain((node.arguments as Tree[])[0] as Tree, sequence);
  if (node.type === 'SequenceExpression' && !sequence) {
    const [zero, value, more] = node.expressions as Tree[];
    if (!more && zero?.value === 0 && wrapped(value as Tree)?.[0] === 'a')
      return plain(value as Tree);
  }
  if (isBlock(node)) {
    const body = node.body as unknown as Tree[];
    const held = body.length === 1 ? guarded(body[0], 'r') : undefined;
    // The braces are the source's where they hold an `await using`, else the rewrite's.
    if (held?.some((n) => n.kind === 'await using')) return { ...node, body: held as never };
    if (held?.length === 1) return plain(held[0] as Tree);
    const turn = body.length === 2 && marker(body[0]) === 'r' ? guarded(body[1], 'p') : undefined;
    if (turn?.length === 1) return plain(turn[0] as Tree);
  }
  // `catch {…}` gets a name for what it tells.
  if (node.type === 'CatchClause' && /^ª+e$/.test(String(field(node, 'param')?.name))) {
    const [told] = field(node, 'body').body as unknown as Tree[];
    if (told && caught(told)) return { ...node, param: null };
  }
  // `=> X` and `=> { return X }` are one: the rewrite makes the first the second.
  if (node.type === 'ArrowFunctionExpression' && node.expression === true)
    return {
      ...node,
      expression: false,
      body: { type: 'BlockStatement', body: [{ type: 'ReturnStatement', argument: node.body }] },
    };
  // `yield` alone gets `void 0`.
  if (node.type === 'YieldExpression' && node.argument) {
    const argument = plain(field(node, 'argument'));
    if (argument.operator === 'void' && field(argument, 'argument').value === 0)
      return { ...node, argument: null };
  }
  return node;
}

/** Where the two differ first, or nothing. */
function difference(a: unknown, b: unknown, at: string): string | undefined {
  if (Array.isArray(a) && Array.isArray(b)) {
    const list = (v: unknown[]) =>
      v.every(isTree) && /\.(?:body|consequent)$/.test(at) ? statements(v) : v;
    const [left, right] = [list(a), list(b)];
    if (left.length !== right.length) return `${at}: ${left.length} and ${right.length} items`;
    for (let i = 0; i < left.length; i++) {
      const found = difference(left[i], right[i], `${at}.${i}`);
      if (found) return found;
    }
    return undefined;
  }
  if (isTree(a) && isTree(b)) {
    const [left, right] = [plain(a, true), plain(b, a.type === 'SequenceExpression')];
    if (left.type !== right.type) return `${at}: ${left.type} and ${right.type}`;
    for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
      if (key === 'start' || key === 'end') continue;
      const found = difference(left[key], right[key], `${at}.${key}`);
      if (found) return found;
    }
    return undefined;
  }
  if (a instanceof RegExp || typeof a === 'bigint') return String(a) === String(b) ? undefined : at;
  if (typeof a === 'object' && a && typeof b === 'object' && b)
    return JSON.stringify(a) === JSON.stringify(b) ? undefined : at;
  return Object.is(a, b) ? undefined : `${at}: ${String(a)} and ${String(b)}`;
}

export function treeDifference(
  source: string,
  rewritten: string,
  options: Options,
): string | undefined {
  try {
    return difference(parse(source, options), parse(rewritten, options), '');
  } catch (error) {
    return String(error);
  }
}
