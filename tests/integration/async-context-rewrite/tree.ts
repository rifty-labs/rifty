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
/** `ªc.q=…;` */
const gives = (node: Tree): boolean => {
  const set = node.type === 'ExpressionStatement' ? field(node, 'expression') : undefined;
  return set?.type === 'AssignmentExpression' && marker({ ...node, expression: set.left }) === 'q';
};
const isBlock = (node: Tree): boolean => node.type === 'BlockStatement';
const declares = (node: Tree, name: RegExp): boolean =>
  node.type === 'VariableDeclaration' &&
  name.test(String(field((node.declarations as Tree[])[0], 'id').name));
/** `throw ªc.o(ªe)`, `ª.o` without a state: the rewrite's own `catch`. `t`: around a `try`'s block. */
const tells = (node: Tree, name = 'o'): boolean => {
  const [only, more] = field(node, 'handler')?.body
    ? (field(field(node, 'handler'), 'body').body as unknown as Tree[])
    : [];
  const call = !more && only?.type === 'ThrowStatement' ? field(only, 'argument') : undefined;
  if (call?.type !== 'CallExpression') return false;
  const { object, property } = field(call, 'callee') as unknown as { object: Tree; property: Tree };
  const [reason, second] = call.arguments as Tree[];
  return (
    /^ª+c?$/.test(String(object?.name)) &&
    property?.name === name &&
    !second &&
    /^ª+e$/.test(String(reason?.name))
  );
};
/** What a `try` of the rewrite holds: around a body the `catch` that tells, and `finally{ªc.<name>}` alone. */
function guarded(node: Tree | undefined, name: string): Tree[] | undefined {
  if (
    node?.type !== 'TryStatement' ||
    (name === 'r' ? node.handler : !tells(node, name === 'p' ? 't' : 'o'))
  )
    return undefined;
  if (!node.finalizer) return undefined;
  const last = field(node, 'finalizer').body as unknown as Tree[];
  return last.length === 1 && marker(last[0]) === name
    ? (field(node, 'block').body as unknown as Tree[])
    : undefined;
}

/** `ª.u;` */
const blind = (node: Tree): boolean =>
  node.type === 'ExpressionStatement' && helper(field(node, 'expression')) === 'u';
/** `await using a = X, b = Y` is a statement each. */
const each = (node: Tree): Tree[] =>
  node.kind === 'await using'
    ? (node.declarations as Tree[]).map((one) => ({ ...node, declarations: [one] }))
    : [node];

function statements(list: readonly Tree[]): Tree[] {
  const kept = list
    .flatMap(each)
    .filter(
      (node) =>
        node.type !== 'EmptyStatement' &&
        marker(node) !== 'r' &&
        marker(node) !== 'b' &&
        !caught(node) &&
        !gives(node) &&
        !blind(node) &&
        !declares(node, /^ª+(?:g\d+|q)$/),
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
    if (held?.length === 2 && marker(held[1]) === 'b') return plain(held[0] as Tree);
    const turn = body.length === 2 && marker(body[0]) === 'b' ? guarded(body[1], 'p') : undefined;
    if (turn?.length === 1) return plain(turn[0] as Tree);
  }
  // `try{ try {…} tells } catch ({ a }) {…}`: the block of the inner one.
  if (node.type === 'TryStatement' && node.handler && !tells(node, 't')) {
    const [inner, more] = field(node, 'block').body as unknown as Tree[];
    if (!more && inner?.type === 'TryStatement' && !inner.finalizer && tells(inner, 't'))
      return { ...node, block: inner.block };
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
    const left = plain(a, true);
    let right = plain(b, a.type === 'SequenceExpression');
    if (left.type === 'TryStatement' && left.finalizer && right.finalizer && tells(right, 't')) {
      const [inner] = field(right, 'block').body as unknown as Tree[];
      right = {
        ...right,
        ...(left.handler ? inner : { handler: null }),
        finalizer: right.finalizer,
      };
      right = plain(right);
    }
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

/** The functions, as `toString` cuts them out, and where a stack points: calls, `new`, `throw`. */
function places(text: string, options: Options): { functions: string[]; points: number[] } {
  const functions: string[] = [];
  const points: number[] = [];
  const own = (at: number): boolean => !/^(?:new[( ])?ª/.test(text.slice(at, at + 8));
  const walk = (value: unknown, member?: Tree): void => {
    if (Array.isArray(value)) for (const item of value) walk(item);
    if (!isTree(value)) return;
    const { type, start } = value as Tree & { start: number };
    const cut = (node: Tree) =>
      text.slice(node.start as never, node.end as never).replace(/^static(?=[\s*[#"'/\w])\s*/, '');
    if (/Function/.test(type)) functions.push(cut(member ?? value));
    if (type === 'ThrowStatement') {
      if (!/^throw ª+c?\.[ot]\(ª/.test(text.slice(start, start + 40))) points.push(start);
    } else if (type === 'NewExpression' && own(start)) points.push(start);
    else if (type === 'CallExpression') {
      const callee = field(value, 'callee');
      const at = callee.type === 'MemberExpression' ? field(callee, 'property') : callee;
      const name = callee.type === 'MemberExpression' ? field(callee, 'object') : callee;
      if (/^(?:Private)?Identifier$/.test(at.type) && !/^ª+c?$/.test(String(name.name)))
        points.push(at.start as never);
    }
    const method =
      type === 'MethodDefinition' ||
      (type === 'Property' && (value.method || value.kind !== 'init'));
    for (const key in value)
      if (key === 'value' && method) walk(value[key], value);
      else walk(value[key]);
  };
  walk(parse(text, options));
  return { functions, points };
}

/** `[line, column]`, both from 1, of each offset. */
function lined(text: string, points: readonly number[]): [number, number][] {
  const starts = [0];
  for (const { index, 0: end } of text.matchAll(/\r\n?|[\n\u2028\u2029]/g))
    starts.push(index + end.length);
  return points.map((at) => {
    let [low, high] = [0, starts.length];
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if ((starts[middle] as number) <= at) low = middle;
      else high = middle;
    }
    return [low + 1, at - (starts[low] as number) + 1];
  });
}

/** Each function's own text without the insertions, and each place mapped back, against the source's. */
export function placesDifference(
  source: string,
  rewritten: string,
  options: Options,
  strip: (text: string) => string,
  column: (line: number, column: number) => number,
): { functions: number; points: number; differ: string[] } {
  const [a, b] = [places(source, options), places(rewritten, options)];
  const differ: string[] = [];
  if (a.functions.length !== b.functions.length) differ.push('number of functions');
  if (a.points.length !== b.points.length)
    differ.push(`${a.points.length} places and ${b.points.length}`);
  a.functions.forEach((text, i) => {
    const back = strip(b.functions[i] ?? '');
    if (back !== text)
      differ.push(`toString\n  - ${text.slice(0, 300)}\n  + ${back.slice(0, 300)}`);
  });
  const [from, to] = [lined(source, a.points), lined(rewritten, b.points)];
  from.forEach(([line, at], i) => {
    const [there, moved] = to[i] ?? [0, 0];
    if (line !== there || at !== column(there, moved))
      differ.push(`place ${line}:${at}, told ${there}:${column(there, moved)}`);
  });
  return { functions: a.functions.length, points: a.points.length, differ };
}
