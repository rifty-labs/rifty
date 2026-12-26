// The async context rewrite: every suspension in guest source saves the realm's frame and
// restores it when the function resumes (`@riftydev/io` `util/async-context.ts`). Insertions
// only, on the line they start on: no line moves, no job is added.
//
// `ªc` is the function's state (`State` there); a function that has resumed runs in a job of its
// own and clears the frame wherever that job ends: at its next suspension and when it is over.
//
//   await X        new(ª?.a)(await new(ª.w)(X,ªc).ª,ªc)?.ª
//   yield X        new(ª?.a)(yield new(ª.w)(X,ªc,1).ª,ªc)?.ª  async generators
//   yield* X       new(ª?.a)(yield* ª.i(X,"…",ªc,1),ªc)?.ª
//   return X       return new(ª.w)(X).ª                       async functions
//   catch {…}      catch {ªc.r;…}                             when the try can suspend
//   for await (a of X) S
//                  {/*ª*/try{/*ª*/for await (a of ª.i(X,"…",ªc))
//                    {/*ª*/ªc.r;try{S}finally{ªc.p}}}/*ª*/finally{ªc.r}}
//   {await using a = X; …}
//                  {/*ª*/try{await using a = X;using ªg0=ªc.k;…}finally{ªc.r}}
//   the body       const ªc=new ª.s;try{/*ª*/…}finally{ªc.x}     `ª.g` in an async generator
//   eval(X)        eval(new(ª.e)(X/*ª*/).ª)                   X's text rewritten when it runs (`script-rewrite.ts`)
//
// `new(ª.w)(X).ª` and getters, no call and no assignment: V8 names an anonymous function after the
// text around it, where a call takes the name away and a target's joins it. `?.` for V8's messages:
// they call the value `(intermediate value)`, as the source's.
//
// A store lost, never another one read: code this does not see, and what the engine calls between
// its own suspension and the next statement (`docs/public/compat`).
import { primordials } from '@riftydev/io';
import { asyncContext } from '@riftydev/io/internal';
import { type Options, Parser, type Program } from 'acorn';
import { type EsmEdit, type EsmWrap, stringLiteral } from './esm-edits.ts';

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

const { defineProperty, hasOwn } = Object;
const includes = primordials.StringPrototypeIncludes as (text: string, part: string) => boolean;

/** The cell's global name: `ª`, or a longer run than any in the source, so no name of it is taken. */
export function markOf(source: string): string {
  let mark = /\\u(?:00|\{0*)aa/i.test(source) ? 'ªª' : 'ª'; // it may spell the name so
  while (includes(source, mark)) mark += 'ª';
  return mark;
}

/**
 * The cell under the name these context and `eval` edits read it by, if one does, in the realm about
 * to compile them: the rewrite may be another realm's. A global, because a rewritten script (`eval`,
 * `node:vm`) has no scope of the loader's. Not asked of the text: a module's may hold the letter in an
 * export's name, decoded.
 */
export function installMark(source: string, edits: readonly EsmEdit[] = []): void {
  let i = 0;
  while (i < edits.length && !reads(edits[i] as EsmEdit)) i++;
  if (i === edits.length) return;
  const mark = markOf(source);
  if (hasOwn(globalThis, mark)) return;
  defineProperty(globalThis, mark, {
    __proto__: null,
    value: asyncContext,
    configurable: true,
  } as PropertyDescriptor);
}

const reads = (edit: EsmEdit): boolean =>
  hasOwn(edit, 'open') && includes((edit as EsmWrap).open, 'ª');

/** A source without this has nothing to rewrite; comments and strings may match. */
export const asyncToken =
  /\bawait\b|\basync(?:\s+function\b|\s*\(|\s+[\w$]+\s*(?:=>|\()|\s*\*|\s*\[)/;

/**
 * acorn's parser that also notes the async functions and any top-level await, so the rewrite walks
 * those and nothing else.
 */
const AsyncParser = Parser.extend(
  (Base) =>
    class extends (Base as unknown as new (...args: unknown[]) => InternalParser) {
      override parseTopLevel(node: Node): Node {
        if (this.inModule && this.input.length >= 4096) {
          const top = this.scopeStack[0];
          indexNames(top.lexical);
          indexNames(top.var);
        }
        return super.parseTopLevel(node);
      }
      override parseFunctionBody(node: Node, a: unknown, b: unknown, c: unknown): void {
        depth++;
        super.parseFunctionBody(node, a, b, c);
        depth--;
        // Post-order: an enclosing async function replaces the ones inside it.
        if (node.async === true) {
          while (roots.length > 0 && (roots[roots.length - 1] as Node).start > node.start)
            roots.pop();
          roots.push(node);
        }
      }
      override parseAwait(forInit: unknown): unknown {
        if (depth === 0) topLevelAwait = true;
        return super.parseAwait(forInit);
      }
      override parseForStatement(node: unknown): Node {
        const parsed = super.parseForStatement(node);
        if (depth === 0 && parsed.await === true) topLevelAwait = true;
        return parsed;
      }
    } as never,
);
// Acorn 8 appends to these lists and calls indexOf(name) for redeclarations and local
// exports. Keep the lists and the first index, catching up only on the next lookup.
function indexNames(names: string[]): void {
  const first = new primordials.SafeMap<string, number>();
  let next = 0;
  defineProperty(names, 'indexOf', {
    __proto__: null,
    value(name: string) {
      while (next < names.length) {
        const entry = names[next] as string;
        if (!first.has(entry)) first.set(entry, next);
        next++;
      }
      return first.get(name) ?? -1;
    },
  } as PropertyDescriptor);
}

interface InternalParser {
  inModule: boolean;
  input: string;
  scopeStack: [{ lexical: string[]; var: string[] }, ...unknown[]];
  parseTopLevel(node: Node): Node;
  parseFunctionBody(node: Node, a: unknown, b: unknown, c: unknown): void;
  parseAwait(forInit: unknown): unknown;
  parseForStatement(node: unknown): Node;
}
let roots: Node[] = [];
let depth = 0;
let topLevelAwait = false;
/** `suspending`: what {@link collectAsyncContextWraps} walks. */
export function parseNotingAsync(
  source: string,
  options: Options,
): { program: Program; suspending: readonly Node[] } {
  roots = [];
  depth = 0;
  topLevelAwait = false;
  const program = AsyncParser.parse(source, options);
  const suspending = topLevelAwait ? [program as unknown as Node] : roots;
  roots = [];
  return { program, suspending };
}

const RECOVER = 'ªc.r';
const OPERAND = ' new(ª.w)(';

interface Scope {
  readonly async: boolean;
  readonly generator: boolean;
  suspends: boolean;
  /** Its body cannot be a block: not rewritten, so it loses the store. */
  readonly skipped?: boolean;
}

/**
 * A body no block can hold. A top-level function shares its name with a `var`, a parameter, another
 * function (in a block too: Annex B) or what `eval` may declare. Or a place the engine suspends in that takes
 * no insertion: `await using a = x, b = y`, where `y` throws, and `for (await using a = x;;)`, some of
 * which crash V8 13.6.
 */
function unfit(body: readonly Node[], disposes: boolean, params: readonly Node[] = []): boolean {
  const names = new Set<string>();
  for (const node of body) {
    if (node.type !== 'FunctionDeclaration') continue;
    const { name } = node.id as unknown as { name: string };
    if (names.has(name)) return true;
    names.add(name);
  }
  if (names.size === 0 && !disposes) return false;
  const binds = (node: Node | null): boolean => {
    switch (node?.type) {
      case 'Identifier':
        return names.has(node.name as string);
      case 'ObjectPattern':
        return (node.properties as Node[]).some((p) => binds((p.value ?? p.argument) as Node));
      case 'ArrayPattern':
        return (node.elements as (Node | null)[]).some(binds);
      case 'AssignmentPattern':
        return binds(node.left as Node);
      case 'RestElement':
        return binds(node.argument as Node);
      default:
        return false;
    }
  };
  const search = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(search);
    const node = value as Node;
    if (node.type === 'FunctionDeclaration') return binds(node.id as Node);
    if (typeof node.type === 'string' && /Function|^Class/.test(node.type)) return false;
    if (node.type === 'ForStatement' && (node.init as Node | null)?.kind === 'await using')
      return true;
    if (node.type === 'VariableDeclaration') {
      const all = node.declarations as Node[];
      if (node.kind === 'await using' && all.length > 1) return true;
      if (node.kind === 'var' && all.some((d) => binds(d.id as Node))) return true;
    }
    if (names.size > 0 && node.type === 'CallExpression') {
      const { type, name } = node.callee as Node;
      if (type === 'Identifier' && name === 'eval') return true;
    }
    return Object.values(node).some(search);
  };
  const nested = body.filter((node) => node.type !== 'FunctionDeclaration');
  return params.some(binds) || search(nested);
}

/** V8's text for an operand that is not iterable: its forms for names, members, calls, literals. */
function notIterable(node: Node, delegate: boolean): string {
  const render = (n: Node): string => {
    const object = n.object as Node;
    const property = n.property as Node;
    switch (n.type) {
      case 'Identifier':
        return n.name as string;
      case 'ThisExpression':
        return 'this';
      case 'Literal':
        return typeof n.value === 'string' ? `"${n.value}"` : (n.raw as string);
      case 'CallExpression':
        return `${render(n.callee as Node)}(...)`;
      case 'MemberExpression':
        if (n.computed !== true) return `${render(object)}.${property.name as string}`;
        return property.type === 'Literal' && typeof property.value === 'string'
          ? `${render(object)}.${property.value}`
          : `${render(object)}[${render(property)}]`;
      case 'SequenceExpression':
        return `(${(n.expressions as Node[]).map(render).join(' , ')})`;
      case 'ObjectExpression':
        return (n.properties as Node[]).length === 0 ? '{}' : '(intermediate value)';
      default:
        return '(intermediate value)';
    }
  };
  const named = node.type === 'Identifier' || node.type === 'Literal';
  if (delegate) {
    return named || node.type === 'ThisExpression'
      ? 'undefined is not a function'
      : 'yield* (intermediate value) is not async iterable';
  }
  const call = node.type === 'CallExpression' || node.type === 'NewExpression';
  return `${render(node)} is not ${call ? 'a function or its return value is not ' : ''}async iterable`;
}

function neverThenable(node: Node | null | undefined): boolean {
  if (!node) return true;
  switch (node.type) {
    case 'Literal':
    case 'TemplateLiteral':
    case 'BinaryExpression':
    case 'UnaryExpression':
    case 'UpdateExpression':
    case 'AwaitExpression':
    case 'ArrayExpression':
    case 'ArrowFunctionExpression':
    case 'FunctionExpression':
      return true;
    default:
      return false;
  }
}

function arrowEnd(node: Node, source: string): number {
  const params = node.params as Node[];
  let at = params.length > 0 ? (params[params.length - 1] as Node).end : node.start;
  for (;;) {
    if (source.startsWith('/*', at)) at = source.indexOf('*/', at + 2) + 2;
    else if (source.startsWith('//', at)) {
      while (!/[\n\r\u2028\u2029]/.test(source[at] as string)) at++;
    } else if (source.startsWith('=>', at)) return at + 2;
    else at++;
  }
}

export interface AsyncContextRewrite {
  readonly wraps: EsmWrap[];
  /** The program's own top level suspends: what goes around it. */
  readonly topLevel: readonly [open: string, close: string] | undefined;
}

/** Around a body that suspends. */
const STATE = 'const ªc=new ª.s;try{';
const OPEN = `${STATE}/*ª*/`;
const GENERATOR_OPEN = OPEN.replace('ª.s', 'ª.g');
const CLOSE = '}finally{ªc.x}';
/** Not the property `ª` of a helper's instance. */
const NAME = /(?<!\.)\u00AA/g;

function marked(source: string, wraps: readonly EsmWrap[], topLevel: boolean): AsyncContextRewrite {
  const own = wraps.filter((w) => w.open !== '' || w.close !== '');
  if (own.length === 0) return { wraps: own, topLevel: undefined };
  const mark = markOf(source);
  if (mark === 'ª') return { wraps: own, topLevel: topLevel ? [OPEN, CLOSE] : undefined };
  const named = (text: string) => text.replace(NAME, mark);
  return {
    wraps: own.map((w) => ({ ...w, open: named(w.open), close: named(w.close) })),
    topLevel: topLevel ? [named(OPEN), named(CLOSE)] : undefined,
  };
}

export function collectAsyncContextWraps(
  suspending: readonly unknown[],
  source: string,
): AsyncContextRewrite {
  const wraps: EsmWrap[] = [];
  const wrap = (start: number, end: number, open: string, close: string): void => {
    if (start < end) wraps.push({ start, end, open, close });
  };
  const disposes = /\busing\b/.test(source); // may hold an `await using`: `unfit` tells
  const program = suspending[0] as Node | undefined;
  const top: Scope = {
    async: false,
    generator: false,
    suspends: false,
    skipped: disposes && program?.type === 'Program' && unfit(program.body as Node[], true),
  };
  let guards = 0;
  let callee: unknown;
  let iterable: unknown;
  let head: unknown;
  /** Where the last bare `yield` ends. */
  let bare = -1;
  walk(suspending, top);
  return marked(source, wraps, top.suspends);

  function func(node: Node): void {
    const body = node.body as Node;
    const block = body.type === 'BlockStatement';
    const skipped =
      node.async === true && block && unfit(body.body as Node[], disposes, node.params as Node[]);
    const scope: Scope = {
      async: node.async === true && !skipped,
      generator: node.generator === true,
      suspends: false,
      skipped,
    };
    walk(node.params, scope);
    if (!block && scope.async) {
      const start = arrowEnd(node, source);
      const at = wraps.length;
      // A placeholder keeps the outer wrap ahead of the inner ones.
      wraps.push({ start, end: node.end, open: '', close: '' });
      if (!neverThenable(body)) wrap(start, node.end, OPERAND, ').ª');
      walk(body, scope);
      if (scope.suspends)
        wraps[at] = {
          start,
          end: node.end,
          open: `{${STATE}return(`,
          close: `)/*ª*/${CLOSE}}`,
        };
      return;
    }
    const statements = block ? (body.body as Node[]) : [];
    let start = body.start + 1;
    for (const { directive, end } of statements) if (typeof directive === 'string') start = end;
    const at = wraps.length;
    wraps.push({ start: body.start, end: body.end, open: '', close: '' });
    walk(block ? statements : body, scope);
    if (scope.suspends)
      wraps[at] = {
        start,
        end: body.end - 1,
        open: `${start === body.start + 1 ? '' : ';'}${scope.generator ? GENERATOR_OPEN : OPEN}`,
        close: CLOSE,
      };
  }

  function suspend(scope: Scope): void {
    scope.suspends = true;
  }

  function walk(value: unknown, scope: Scope, label?: number): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) walk(value[i], scope);
      return;
    }
    const node = value as Node;
    if (typeof node.type !== 'string') return;
    switch (node.type) {
      case 'ForStatement':
      case 'ForInStatement':
        head = node.init ?? node.left;
        break;
      case 'ExpressionStatement':
      case 'ThrowStatement':
        ended(node, scope);
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        func(node);
        return;
      case 'PropertyDefinition':
        if (node.computed === true) walk(node.key, scope);
        walk(node.value, { async: false, generator: false, suspends: false });
        return;
      case 'StaticBlock':
        walk(node.body, { async: false, generator: false, suspends: false });
        return;
      case 'LabeledStatement':
        walk(node.body, scope, label ?? node.start);
        return;
      case 'CallExpression':
      case 'TaggedTemplateExpression':
        callee = node.callee ?? node.tag;
        break;
      case 'AwaitExpression':
        if (scope.skipped) break;
        suspend(scope);
        resumed(node);
        wrap(node.start + 5, node.end, OPERAND, ',ªc).ª');
        walk(node.argument, scope);
        return;
      case 'YieldExpression':
        if (scope.async) {
          suspend(scope);
          const argument = node.argument as Node | null;
          resumed(node);
          if (node.delegate === true) iterated(argument as Node, true);
          else if (argument) wrap(node.start + 5, node.end, OPERAND, ',ªc,1).ª');
          // `yield` alone: nothing to hang the operand on but the wrap's end.
          else {
            wrap(node.start, node.end, '', `${OPERAND}void 0,ªc,1).ª`);
            bare = node.end;
          }
        }
        break;
      case 'ReturnStatement': {
        const argument = node.argument as Node | null;
        if (scope.async && argument) {
          if (scope.generator) {
            suspend(scope);
            returned(node, argument, ',ªc).ª');
          } else if (!neverThenable(argument)) returned(node, argument, ').ª');
        }
        ended(node, scope);
        return;
      }
      case 'TryStatement': {
        const block = node.block as Node;
        const handler = node.handler as Node | null;
        const finalizer = node.finalizer as Node | null;
        const outer = scope.suspends;
        scope.suspends = false;
        walk(block, scope);
        const inBlock = scope.suspends;
        if (handler) {
          walk(handler.param, scope);
          const body = handler.body as Node;
          if (inBlock) enter(body);
          walk(body, scope);
        }
        if (finalizer) {
          if (scope.suspends) enter(finalizer);
          walk(finalizer, scope);
        }
        scope.suspends ||= outer;
        return;
      }
      case 'BlockStatement':
        if (!scope.skipped && (node.body as Node[]).some((n) => n.kind === 'await using'))
          wrap(node.start, node.end, '{/*ª*/try', `finally{${RECOVER}}}`);
        break;
      case 'VariableDeclaration':
        // Suspends where its block ends, however it is left.
        if (node.kind === 'await using' && !scope.skipped) {
          suspend(scope);
          wrap(node.start, node.end, '', `;using ${guarded()};`);
        }
        if (node === head) break;
        ended(node, scope);
        return;
      case 'ArrayExpression':
        for (const element of node.elements as (Node | null)[]) {
          if (element?.type === 'SpreadElement') iterable = element.argument;
          walk(element, scope);
        }
        return;
      case 'ForOfStatement': {
        iterable = node.right;
        const left = node.left as Node;
        const using = left.kind === 'await using';
        if ((node.await !== true && !using) || scope.skipped) break;
        suspend(scope);
        const body = node.body as Node;
        wrap(label ?? node.start, node.end, '{/*ª*/try{/*ª*/', `}/*ª*/finally{${RECOVER}}}`);
        if (node.await === true) iterated(node.right as Node, false);
        wrap(body.start, body.end, `{/*ª*/${RECOVER};try{`, '}finally{ªc.p}}');
        walk(using ? left.declarations : left, scope);
        walk(node.right, scope);
        walk(body, scope);
        return;
      }
    }
    children(node, scope);
  }

  function children(node: Node, scope: Scope): void {
    for (const key in node) {
      if (key !== 'type' && key !== 'start' && key !== 'end' && hasOwn(node, key)) {
        walk(node[key], scope);
      }
    }
  }

  /** A statement: one that a line's end closed after a bare `yield` is not closed after the helper. */
  function ended(node: Node, scope: Scope): void {
    const at = wraps.length;
    const { start, end } = node;
    if (scope.async && scope.generator) wraps.push({ start, end, open: '', close: '' });
    children(node, scope);
    if (scope.async && scope.generator && bare === end)
      wraps[at] = { start, end, open: '', close: '/*ª*/;' };
  }

  /** The state set right at a block's start: after an empty one the function goes on too. */
  function enter(block: Node): void {
    const empty = (block.body as Node[]).length === 0;
    if (empty) wrap(block.end - 1, block.end, `${RECOVER};`, '');
    else wrap(block.start + 1, block.end - 1, `${RECOVER};`, '');
  }

  /** A callee is no member of the helper's instance: that would be its `this`. */
  function resumed(node: Node): void {
    if (node === callee) wrap(node.start, node.end, '(/*ª*/0,new(ª?.a)(', ',ªc)?.ª/*ª*/)');
    else
      wraps.push({
        start: node.start,
        end: node.end,
        open: 'new(ª?.a)(',
        // Of an optional member V8 loses the place there; a stack's header has the text back.
        close: node === iterable ? ',ªc).ª' : ',ªc)?.ª',
        value: true,
      });
  }

  function guarded(): string {
    return `ªg${guards++}=ªc.k`;
  }

  function iterated(operand: Node, delegate: boolean): void {
    const list = operand.type === 'SequenceExpression';
    const message = stringLiteral(notIterable(operand, delegate));
    const close = `,${message},ªc${delegate ? ',1' : ''})`;
    wrap(
      operand.start,
      operand.end,
      list ? ' ª.i(/*ª*/(' : ' ª.i(',
      list ? `)/*ª*/${close}` : close,
    );
  }

  /** Around a `return`'s operand, parentheses included: from the keyword to the operand's close. */
  function returned(node: Node, argument: Node, close: string): void {
    let end = node.end;
    // Drop a trailing `;` the statement owns; comments between stay inside.
    if (source[end - 1] === ';' && end - 1 >= argument.end) end--;
    // A comma operand stays one argument.
    const list = argument.type === 'SequenceExpression';
    wrap(node.start + 6, end, list ? `${OPERAND}/*ª*/(` : OPERAND, list ? `)/*ª*/${close}` : close);
  }
}
