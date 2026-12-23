// The async context rewrite: every suspension in guest source saves the realm's frame and
// restores it when the function resumes (`@riftydev/io` `util/async-context.ts`). Insertions
// only, on the line they start on: no line moves, no job is added.
//
// `ªc` is the function's state (`State` there); a function that has resumed runs in a job of its
// own and clears the frame wherever that job ends: at its next suspension and when it is over.
//
//   await X        new(ª.a)(await new(ª.w)(X,ªc).ª,ªc).ª      `yield X` of an async generator too
//   yield* X       new(ª.a)(yield* ª.i(X,"…",ªc,1),ªc).ª
//   return X       return new(ª.w)(X).ª                       async functions
//   catch {…}      catch {ªc.r;…}                             when the try can suspend
//   for await (a of X) S
//                  {/*ª*/for await (a of ª.i(X,"…",ªc))
//                    {/*ª*/ªc.r;try{S}finally{ªc.p}};ªc.r}
//   {await using a = X; …}
//                  {/*ª*/try{await using a = X;using ªg0=ªc.k;…}finally{ªc.r}}
//   the body       const ªc=new ª.s;try{/*ª*/…}finally{ªc.x}
//   eval(X)        eval(new(ª.e)(X/*ª*/).ª)                   X's text rewritten when it runs
//
// `new(ª.w)(X).ª` and getters, no call and no assignment: V8 names an anonymous function after the
// text around it, where a call takes the name away and a target's joins it. Its messages read `(intermediate value).ª`
// for `(intermediate value)`; a stack's header has it back (`internal/async-context-text.ts`).
//
// A store lost, never another one read: code this does not see, and what the engine calls between
// its own suspension and the next statement (`docs/public/compat`).
import { asyncContext } from '@riftydev/io/internal';
import { type Options, Parser, type Program } from 'acorn';
import { type EsmWrap, applyEdits } from './esm-edits.ts';

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

const { defineProperty, hasOwn } = Object;

asyncContext.e = class {
  ª: unknown;
  constructor(text: unknown) {
    this.ª = typeof text === 'string' ? rewriteScript(text).source : text;
  }
};
/**
 * The cell's global name: `ª`, or a longer run than any in the source, so no name of it is taken.
 * A global, because a rewritten script (`eval`, `node:vm`) has no scope of the loader's.
 */
function markOf(source: string): string {
  let mark = 'ª';
  while (source.includes(mark)) mark += 'ª';
  if (!hasOwn(globalThis, mark))
    defineProperty(globalThis, mark, {
      __proto__: null,
      value: asyncContext,
      configurable: true,
    } as PropertyDescriptor);
  return mark;
}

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
interface InternalParser {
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

/** A top-level function of the body shares its name with a `var` or another: no block holds both. */
function clashes(body: readonly Node[]): boolean {
  const names = new Set<string>();
  for (const node of body) {
    if (node.type !== 'FunctionDeclaration') continue;
    const { name } = node.id as unknown as { name: string };
    if (names.has(name)) return true;
    names.add(name);
  }
  if (names.size === 0) return false;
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
    if (typeof node.type === 'string' && /Function|^Class/.test(node.type)) return false;
    if (node.type === 'VariableDeclaration' && node.kind === 'var') {
      if ((node.declarations as Node[]).some((d) => binds(d.id as Node))) return true;
    }
    return Object.values(node).some(search);
  };
  return search(body);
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

/** Text a direct or `(0, eval)(…)` eval compiles goes through the rewrite when it runs. */
export function evalWrap(argument: { start: number; end: number }, source: string): EsmWrap {
  const mark = markOf(source);
  const { start, end } = argument;
  return { start, end, open: `new(${mark}.e)(`, close: `/*${mark}*/).ª` };
}

/** Script text compiled outside the module loader (`eval`, `node:vm`). */
export function rewriteScript(source: string): { source: string; shifts: readonly number[] } {
  const unchanged = { source, shifts: [] };
  if (!asyncToken.test(source)) return unchanged;
  let suspending: readonly Node[];
  try {
    ({ suspending } = parseNotingAsync(source, {
      ecmaVersion: 'latest',
      allowNewTargetOutsideFunction: true,
      allowSuperOutsideMethod: true,
      checkPrivateFields: false,
    } as Options));
  } catch {
    return unchanged; // the engine reports it
  }
  const { wraps } = collectAsyncContextWraps(suspending, source);
  if (wraps.length === 0) return unchanged;
  const { body, columnShifts } = applyEdits(source, [wraps]);
  return { source: body, shifts: columnShifts };
}

export function collectAsyncContextWraps(
  suspending: readonly unknown[],
  source: string,
): AsyncContextRewrite {
  const wraps: EsmWrap[] = [];
  const wrap = (start: number, end: number, open: string, close: string): void => {
    if (start < end) wraps.push({ start, end, open, close });
  };
  const top: Scope = { async: false, generator: false, suspends: false };
  let guards = 0;
  let callee: unknown;
  walk(suspending, top);
  return marked(source, wraps, top.suspends);

  function func(node: Node): void {
    const body = node.body as Node;
    const block = body.type === 'BlockStatement';
    const skipped = node.async === true && block && clashes(body.body as Node[]);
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
        open: start === body.start + 1 ? OPEN : `;${OPEN}`,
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
          else if (argument) wrap(node.start + 5, node.end, OPERAND, ',ªc).ª');
          // `yield` alone: nothing to hang the operand on but the wrap's end.
          else wrap(node.start, node.end, '', `${OPERAND}void 0,ªc).ª`);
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
        break;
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
        break;
      case 'ForStatement': {
        const init = node.init as Node | null;
        if (init?.kind !== 'await using' || scope.skipped) break;
        suspend(scope);
        wrap(label ?? node.start, node.end, '{/*ª*/', `;${RECOVER}}`);
        // Of the same `await using`, so one job more than the engine's own.
        wrap(init.start, init.end, '', `,${guarded()}`);
        for (const key of ['declarations', 'test', 'update', 'body'])
          walk(key === 'declarations' ? init[key] : node[key], scope);
        return;
      }
      case 'ForOfStatement': {
        const left = node.left as Node;
        const using = left.kind === 'await using';
        if ((node.await !== true && !using) || scope.skipped) break;
        suspend(scope);
        const body = node.body as Node;
        wrap(label ?? node.start, node.end, '{/*ª*/', `;${RECOVER}}`);
        if (node.await === true) iterated(node.right as Node, false);
        wrap(body.start, body.end, `{/*ª*/${RECOVER};try{`, `}finally{ªc.${using ? 'q' : 'p'}}}`);
        walk(using ? left.declarations : left, scope);
        walk(node.right, scope);
        walk(body, scope);
        return;
      }
    }
    for (const key in node) {
      if (key !== 'type' && key !== 'start' && key !== 'end' && hasOwn(node, key)) {
        walk(node[key], scope);
      }
    }
  }

  /** The state set right at a block's start: after an empty one the function goes on too. */
  function enter(block: Node): void {
    const empty = (block.body as Node[]).length === 0;
    if (empty) wrap(block.end - 1, block.end, `${RECOVER};`, '');
    else wrap(block.start + 1, block.end - 1, `${RECOVER};`, '');
  }

  /** A callee is no member of the helper's instance: that would be its `this`. */
  function resumed(node: Node): void {
    if (node === callee) wrap(node.start, node.end, '(/*ª*/0,new(ª.a)(', ',ªc).ª/*ª*/)');
    else
      wraps.push({
        start: node.start,
        end: node.end,
        open: 'new(ª.a)(',
        close: ',ªc).ª',
        value: true,
      });
  }

  function guarded(): string {
    return `ªg${guards++}=ªc.k`;
  }

  function iterated(operand: Node, delegate: boolean): void {
    const list = operand.type === 'SequenceExpression';
    const message = JSON.stringify(notIterable(operand, delegate));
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
