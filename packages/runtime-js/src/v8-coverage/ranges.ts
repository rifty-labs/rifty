/**
 * Which counters V8's block coverage has for a source, and the edits that keep them.
 *
 * After V8 13.6 as Node 24.16.0 carries it (BSD-3-Clause): which syntax has a range and where it starts,
 * `src/parsing/parser-base.h`; which continuation goes, `src/ast/source-range-ast-visitor.cc`; where
 * one counts, `src/interpreter/bytecode-generator.cc`.
 */
import { type Options, Parser, type Token } from 'acorn';
import type { CoverageEdits } from '../module-loader/coverage-edits.ts';
import type { EsmEdit } from '../module-loader/esm-edits.ts';

interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  // biome-ignore lint/suspicious/noExplicitAny: an acorn node, asked by its type.
  readonly [key: string]: any;
}

/** `end` -1: up to the next range, or the parent's end. `at`: its counter. */
export interface Slot {
  readonly start: number;
  readonly end: number;
  readonly at: number;
}

export interface CoveredFunction {
  name: string;
  readonly start: number;
  readonly end: number;
  readonly at: number;
  readonly slots: Slot[];
  /** V8 compiles it at once, with this one: it has block coverage before its first call. */
  eagerIn?: CoveredFunction;
}

export interface CoveragePlan {
  readonly edits: CoverageEdits;
  readonly functions: readonly CoveredFunction[];
  readonly counters: number;
  /** Nothing in it could count. */
  readonly silent: boolean;
}

/** A line end JSON leaves in a string would move the text's lines. */
const quoted = (text: string): string =>
  JSON.stringify(text).replace(/[\u2028\u2029]/g, (end) => `\\u${end.charCodeAt(0).toString(16)}`);
const FUNCTION = /^(?:Arrow)?Function/;
/** Around each insertion, a space of JavaScript's no source has: `Function.prototype.toString` drops what is between two. */
const EDGE = '\f\v';

/** `base`: the first counter's place among the realm's. */
export function planCoverage(
  source: string,
  mark: string,
  options: Options,
  base: number,
): CoveragePlan {
  const tokens: Token[] = [];
  const program = Parser.parse(source, {
    ...options,
    onToken: tokens,
    preserveParens: true,
  }) as unknown as Node;
  /** Of statements, outside every other edit of the same range, and of expressions, inside. */
  const outer: EsmEdit[] = [];
  const inner: EsmEdit[] = [];
  const functions: CoveredFunction[] = [];
  const claimed = new Set<number>();
  /** What a call or a tagged template calls. */
  const called = new Set<Node>();
  /** Where a function starts that V8 takes for one called on the spot. */
  const eager = new Set<number>();
  let counters = 0;
  /** Functions, classes and calls of `eval` so far. */
  let closures = 0;
  /** Above 0: in code V8 sees is never reached; it compiles none of it, and lists none of its functions. */
  let dead = 0;
  const unreached = (never: boolean, read: () => void): void => {
    if (never) dead++;
    read();
    if (never) dead--;
  };
  /** What a `break` here may leave, and whether one does. */
  const targets: { readonly label?: string; left: boolean }[] = [];
  /** A `continue` in the innermost loop, and those for a label. */
  let again = false;
  const named = new Set<string>();
  /** The labels right before the statement being read. */
  let labels: readonly string[] = [];
  const leaving = (label: string | undefined, read: () => void): boolean => {
    const target = { ...(label !== undefined && { label }), left: false };
    targets.push(target);
    read();
    targets.pop();
    return target.left;
  };
  /** Its value is what the program's own completion value is: a script's top level. */
  let completes = options.sourceType !== 'module';
  let own: CoveredFunction;

  // V8's `FuncNameInferrer`: a function no syntax names is called after the names read around it.
  let names: {
    readonly text: string;
    readonly variable?: boolean;
    readonly enclosing?: boolean;
  }[] = [];
  let unnamed: (CoveredFunction | undefined)[] = [];
  let open = 0;
  const naming = (read: () => void): void => {
    const { length } = names;
    open++;
    read();
    names.length = length;
    open--;
  };
  const noted = (text: string, variable = false): void => {
    if (open > 0 && (variable || text !== 'prototype')) names.push({ text, variable });
  };
  const infer = (): void => {
    const all = names.filter((name, i) => !(name.variable && names[i + 1]?.variable));
    for (const covered of unnamed)
      if (covered) covered.name = all.map(({ text }) => text).join('.');
    unnamed = [];
  };
  /** After `= value`: what is called there is not what the target is named after. */
  const assigned = (value: Node): void => {
    if (/^(?:Call|New)Expression$/.test(bare(value).type)) {
      if (open > 0) unnamed.pop();
    } else infer();
  };
  const bare = (node: Node): Node =>
    node.type === 'ParenthesizedExpression' ? bare(node.expression) : node;
  /** The name a definition gives its function, for the next one entered. */
  let given: { readonly node: Node; readonly name: string } | undefined;
  const gives = (target: Node | null, name: string, value: Node | null | undefined): void => {
    if (!value || (target && target.type !== 'Identifier')) return;
    const node = bare(value);
    if (/^(?:Arrow)?Function|^Class/.test(node.type) && !node.id) given = { node, name };
  };

  /** The first token at `from` or after it. */
  const index = (from: number): number => {
    let low = 0;
    let high = tokens.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((tokens[middle] as Token).start < from) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  const next = (from: number): Token | undefined => tokens[index(from)];
  const count = (at: number): string => `${mark}.k[${base + at}]++`;
  /** A statement that counts and leaves the completion value alone. */
  const counts = (at: number): string =>
    completes ? `{let ${mark}z=${count(at)}}` : `${count(at)};`;
  const edge = source.includes(EDGE) ? '' : EDGE;
  const inserted = (text: string): string => text && `${edge}${text}${edge}`;
  const wrap = (start: number, end: number, open: string, close: string, to = outer): void => {
    // The rewriting of an async generator gives a bare `yield` its operand.
    const list = source.slice(start, end) === 'yield' ? outer : to;
    list.push({ start, end, open: inserted(open), close: inserted(close) });
  };
  const slot = (start: number, end: number): number => {
    if (dead === 0) own.slots.push({ start, end, at: counters });
    return counters++;
  };
  const drop = (at: number): void => {
    const { slots } = own;
    const place = slots.findIndex((slot) => slot.at === at);
    if (place >= 0) slots.splice(place, 1);
  };
  const claim = (position: number): boolean => {
    if (claimed.has(position)) return false;
    claimed.add(position);
    return true;
  };
  const enter = (name: string, start: number, end: number): CoveredFunction => {
    own = { name, start, end, at: counters++, slots: [] };
    if (dead === 0) functions.push(own);
    return own;
  };
  /** Around an expression: `(count,expression)`. */
  const counted = (node: Node, at: number): void =>
    wrap(node.start, node.end, `(${count(at)},`, ')', inner);

  /**
   * What a line end closes stays closed: a `)` of ours at its end would take the next line's `(` or `[` for its own.
   * Before the insertions inside, so it stands after them.
   */
  const ends = (node: Node): void => {
    if (source[node.end - 1] !== ';') wrap(node.start, node.end, '', ';');
  };
  /** A continuation right after a statement: the outermost of one place, none for a list's last. */
  const after = (node: Node, position: number, last: boolean): void => {
    if (claim(position) && !last) wrap(node.start, node.end, '', `;${counts(slot(position, -1))}`);
  };
  /** Whether nothing after it is reached. */
  const list = (statements: readonly Node[], last: boolean): boolean => {
    let end: Node | undefined;
    // V8 hoists a declaration out of its list, and drops `;`.
    for (const node of statements)
      if (node.type !== 'EmptyStatement' && node.type !== 'FunctionDeclaration') end = node;
    let over = false;
    for (const node of statements) {
      if (over && node.type !== 'FunctionDeclaration') dead++;
      const ended = statement(node, last && node === end);
      if (over && node.type !== 'FunctionDeclaration') dead--;
      over ||= ended;
    }
    return over;
  };
  const body = (node: Node, at: number, never = false): boolean => {
    wrap(node.start, node.end, `{${counts(at)}`, '}');
    let over = false;
    unreached(never, () => {
      over = statement(node, false);
    });
    return over;
  };

  /** What V8 knows of a condition before it runs: a literal, or `!` of one. */
  function truth(node: Node): boolean | undefined {
    const own = bare(node);
    if (own.type === 'Literal' && !own.regex) return Boolean(own.value ?? own.bigint);
    if (own.type !== 'UnaryExpression' || own.operator !== '!') return undefined;
    const known = truth(own.argument);
    return known === undefined ? undefined : !known;
  }

  const expression = (node: Node | null): void => naming(() => visit(node));

  /** Whether what follows it is never reached, as V8 sees it. */
  function statement(node: Node, last: boolean): boolean {
    const mine = labels;
    labels = [];
    if (/^(?:Expression|Return|Throw)Statement$|^VariableDeclaration$/.test(node.type)) ends(node);
    switch (node.type) {
      case 'EmptyStatement':
        return false;
      case 'BlockStatement':
        after(node, node.end, last);
        return list(node.body, true);
      case 'IfStatement': {
        const { consequent, alternate } = node;
        const { end } = alternate ?? consequent;
        const continues = claim(end) && !last;
        const then = slot(consequent.start, consequent.end);
        const other = alternate ? slot(consequent.end, alternate.end) : 0;
        if (continues) wrap(node.start, node.end, '', `;${counts(slot(end, -1))}`);
        expression(node.test);
        const known = truth(node.test);
        const one = body(consequent, then, known === false);
        const two = alternate ? body(alternate, other, known === true) : false;
        return known === undefined ? one && two : known ? one : two;
      }
      case 'ForStatement':
      case 'ForInStatement':
      case 'ForOfStatement':
      case 'WhileStatement':
      case 'DoWhileStatement': {
        const { end } = node.body;
        // V8 puts a loop with a `let` into a block, whose last statement it is.
        const head = node.init ?? node.left;
        const blocked = head?.type === 'VariableDeclaration' && head.kind !== 'var';
        const continues = claim(end) && !(last && !blocked);
        const round = slot(node.body.start, end);
        const rest = continues ? slot(end, -1) : 0;
        if (continues) wrap(node.start, node.end, '', `;${counts(rest)}`);
        const before = closures;
        visit(node.init);
        visit(node.left);
        expression(node.right);
        const known = node.test
          ? truth(node.test)
          : node.type === 'ForStatement'
            ? true
            : undefined;
        const never = known === false && node.type !== 'DoWhileStatement';
        expression(node.test);
        unreached(never && !blocked, () => expression(node.update));
        const held = again;
        again = false;
        let ended = false;
        const left = leaving(undefined, () => {
          ended = body(node.body, round, never);
        });
        const rounds = node.type === 'ForStatement' && blocked && closures > before;
        const over =
          !left &&
          // V8 leaves a loop with a binding for each round by a jump of its own.
          ((known === true && !rounds) ||
            (node.type === 'DoWhileStatement' &&
              ended &&
              !again &&
              !mine.some((label) => named.has(label))));
        again = held;
        for (const label of mine) named.delete(label);
        // Of one never entered V8 compiles no round to count.
        if (rounds && never) drop(round);
        if (!continues || (rounds && never)) return over;
        const less = `${mark}.k[${base + rest}]--`;
        // V8 goes past the count of what follows.
        if (node.type === 'ForInStatement')
          wrap(
            node.right.start,
            node.right.end,
            `new(${mark}.v)(${base + rest},(`,
            `))?.${'ª'}`,
            inner,
          );
        // With a binding for each round V8 counts what follows by the round, not by the exit.
        else if (rounds) {
          const { test, update } = node;
          if (test) wrap(test.start, test.end, '(', `)||(${less},!1)`, inner);
          if (update) counted(update, rest);
          else {
            const paren = tokens[index(node.body.start) - 1] as Token;
            wrap(paren.start, paren.end, count(rest), '');
          }
        }
        return over;
      }
      case 'BreakStatement':
      case 'ReturnStatement':
      case 'ThrowStatement':
      case 'ContinueStatement':
        // Never counted.
        if (claim(node.end) && !last) slot(node.end, -1);
        if (node.type === 'BreakStatement' && dead === 0) {
          let target: (typeof targets)[number] | undefined;
          for (const one of targets) if (one.label === node.label?.name) target = one;
          if (target) target.left = true;
        }
        if (node.type === 'ContinueStatement' && dead === 0) {
          if (node.label) named.add(node.label.name);
          else again = true;
        }
        expression(node.argument);
        return true;
      case 'SwitchStatement': {
        // Of one that declares, V8 makes a block, whose last statement it is.
        const declares = (node.cases as Node[]).some(({ consequent }) =>
          consequent.some(
            (one: Node) =>
              /^(?:Class|Function)Declaration$/.test(one.type) || (one.kind && one.kind !== 'var'),
          ),
        );
        after(node, node.end, last && !declares);
        expression(node.discriminant);
        let over = false;
        let every = false;
        const left = leaving(undefined, () => {
          for (const clause of node.cases as Node[]) {
            const at = slot(clause.start, clause.end);
            expression(clause.test);
            let colon = next(clause.test ? clause.test.end : clause.start + 7) as Token;
            while (colon.type.label !== ':') colon = next(colon.end) as Token;
            wrap(colon.start, colon.end, '', counts(at));
            over = list(clause.consequent, true);
            every ||= !clause.test;
          }
        });
        return every && over && !left;
      }
      case 'TryStatement': {
        const handler = node.handler as Node | null;
        const finalizer = node.finalizer as Node | null;
        after(node, (finalizer ?? (handler as Node)).end, last);
        let final = 0;
        let over: boolean;
        if (finalizer) {
          const keyword = next((handler ?? (node.block as Node)).end) as Token;
          final = slot(keyword.start, finalizer.end);
        }
        if (handler) {
          // V8's `try { try … catch … } finally …`.
          if (finalizer && claim(handler.end))
            wrap(node.start, handler.end, 'try{', `;${counts(slot(handler.end, -1))}}`);
          const at = slot(handler.start, handler.end);
          claim(node.block.end);
          over = list(node.block.body, true);
          visit(handler.param);
          over = entered(handler.body, at) && over;
        } else {
          claim(node.block.end);
          over = list(node.block.body, true);
        }
        return (finalizer ? entered(finalizer, final) : false) || over;
      }
      case 'LabeledStatement': {
        let over = false;
        labels = [...mine, node.label.name];
        const left = leaving(node.label.name, () => {
          over = statement(node.body, last);
        });
        return over && !left;
      }
      case 'DebuggerStatement':
        return false;
      case 'WithStatement':
        expression(node.object);
        statement(node.body, false);
        return false;
      case 'ExpressionStatement':
        // The operand the rewriting gives it ends in a `;` of its own.
        if (node.expression.type === 'YieldExpression' && node.end === node.start + 5) {
          if (claim(node.end)) wrap(node.start, node.end, '', `;${count(slot(node.end, -1))};`);
        } else expression(node.expression);
        return false;
      default:
        visit(node);
        return false;
    }
  }
  /** A `catch` or `finally` block, counted as entered. */
  function entered(block: Node, at: number): boolean {
    claim(block.end);
    wrap(block.start, block.start + 1, '', counts(at));
    return list(block.body, true);
  }

  /** V8's `ParseAssignmentExpression`: a scope of names of its own. */
  const visitAll = (nodes: readonly (Node | null)[]): void => {
    for (const node of nodes) naming(() => visit(node));
  };

  function visit(node: Node | null | undefined): void {
    if (!node || typeof node.type !== 'string') return;
    if (FUNCTION.test(node.type)) {
      const name = node.id?.name ?? (given?.node === node ? given.name : '');
      declared(node, name, node.start, name === '');
      return;
    }
    if (/Statement$/.test(node.type)) {
      statement(node, false);
      return;
    }
    switch (node.type) {
      case 'LogicalExpression': {
        visit(node.left);
        const at = slot((next(node.left.end) as Token).start, node.right.end);
        counted(node.right, at);
        const known = truth(node.left);
        const never =
          node.operator === '??'
            ? known !== undefined && bare(node.left).raw !== 'null'
            : known === (node.operator === '||');
        unreached(never, () => visit(node.right));
        return;
      }
      case 'ConditionalExpression': {
        let { alternate } = node;
        while (alternate.type === 'ConditionalExpression') alternate = alternate.alternate;
        visit(node.test);
        counted(node.consequent, slot((next(node.test.end) as Token).start, node.consequent.end));
        const known = truth(node.test);
        unreached(known === false, () => visit(node.consequent));
        counted(node.alternate, slot((next(node.consequent.end) as Token).start, alternate.end));
        unreached(known === true, () => visit(node.alternate));
        return;
      }
      case 'AwaitExpression':
      case 'YieldExpression': {
        const token = next(node.end);
        const position = token?.type.label === ';' ? token.end : node.end;
        if (claim(position))
          // Called, it is a value: `x.ª()` would be a method's call.
          wrap(
            node.start,
            node.end,
            `${called.has(node) ? '(0,' : ''}new(${mark}.j)(${base + slot(position, -1)},`,
            `)?.${'ª'}${called.has(node) ? ')' : ''}`,
            inner,
          );
        visit(node.argument);
        return;
      }
      case 'Identifier':
        noted(node.name, true);
        return;
      case 'ExportNamedDeclaration':
        if (node.declaration?.type === 'VariableDeclaration') ends(node.declaration);
        break;
      case 'ExportDefaultDeclaration':
        gives(null, 'default', node.declaration);
        visit(node.declaration);
        return;
      case 'VariableDeclaration':
        for (const { id, init } of node.declarations as Node[])
          naming(() => {
            visit(id);
            if (!init) return;
            gives(id, id.name, init);
            naming(() => visit(init));
            if (id.type === 'Identifier') assigned(init);
          });
        return;
      case 'AssignmentPattern':
        visit(node.left);
        gives(node.left, node.left.name, node.right);
        naming(() => visit(node.right));
        infer();
        return;
      case 'AssignmentExpression':
        naming(() => {
          visit(node.left);
          gives(node.left, node.left.name, node.right);
          naming(() => visit(node.right));
          if (/^(?:|\|\||&&|\?\?)=$/.test(node.operator)) assigned(node.right);
          else if (open > 0) unnamed.pop();
        });
        return;
      case 'ParenthesizedExpression':
        eager.add((tokens[index(node.start) + 1] as Token).start);
        break;
      case 'UnaryExpression':
        if (node.operator === '!' && node.argument.type === 'FunctionExpression')
          eager.add(node.argument.start);
        break;
      case 'SequenceExpression':
        visitAll(node.expressions);
        return;
      case 'ArrayExpression':
        visitAll(node.elements);
        return;
      case 'NewExpression':
        visit(node.callee);
        visitAll(node.arguments);
        return;
      case 'MemberExpression':
        if (node.optional) {
          const at = slot((next(node.object.end) as Token).start, node.end);
          const { property } = node;
          if (property.type === 'PrivateIdentifier')
            wrap(
              node.object.start,
              node.object.end,
              `new(${mark}.l)(${base + at},`,
              `)?.${'ª'}`,
              inner,
            );
          else if (node.computed) counted(property, at);
          // The name stays the source's, between the quotes.
          else
            inner.push({
              start: property.start,
              end: property.end,
              open: `${edge}[(${count(at)},"`,
              close: `")]${edge}`,
            });
        }
        visit(node.object);
        if (!node.computed) {
          if (node.property.type === 'Identifier') noted(node.property.name);
        } else {
          naming(() => visit(node.property));
          const { value } = bare(node.property);
          noted(typeof value === 'string' ? value : '<computed>');
        }
        return;
      case 'CallExpression':
        if (node.optional) {
          const link = next(node.callee.end) as Token;
          const at = slot(link.start, node.end);
          const first = node.arguments[0] as Node | undefined;
          if (first) counted(first.type === 'SpreadElement' ? first.argument : first, at);
          else {
            const paren = next(link.end) as Token;
            wrap(paren.start, paren.end, '', `...(${count(at)},${mark}.h)`, inner);
          }
        }
        called.add(bare(node.callee));
        if (node.callee.type === 'FunctionExpression') eager.add(node.callee.start);
        if (node.callee.name === 'eval') closures++;
        visit(node.callee);
        visitAll(node.arguments);
        if (open > 0) unnamed.pop();
        return;
      case 'TaggedTemplateExpression':
        called.add(bare(node.tag));
        break;
      case 'Property':
        naming(() => {
          if (node.computed) visit(node.key);
          else if (!node.shorthand) noted(keyText(node.key));
          if (node.method || node.kind !== 'init') {
            declared(node.value, node.computed ? '' : keyName(node), node.start, node.computed);
          } else {
            if (!node.computed) gives(null, keyText(node.key), node.value);
            naming(() => visit(node.value));
          }
          infer();
        });
        return;
      case 'ClassDeclaration':
      case 'ClassExpression':
        closures++;
        visit(node.superClass);
        members(node.body, node.id?.name ?? (given?.node === node ? given.name : ''));
        return;
    }
    children(node);
  }

  function children(node: Node): void {
    for (const key in node) {
      const value = node[key];
      if (Array.isArray(value)) for (const item of value) visit(item);
      else if (value && typeof value === 'object') visit(value);
    }
  }

  const keyText = (key: Node): string =>
    key.type === 'PrivateIdentifier'
      ? `#${key.name}`
      : `${key.type === 'Literal' ? key.value : (key.name ?? '')}`;
  function keyName({ key, kind }: Node): string {
    const name = keyText(key);
    return kind === 'get' || kind === 'set' ? `${kind} ${name}` : name;
  }

  function members(node: Node, name: string): void {
    const fields: Node[] = [];
    const statics: Node[] = [];
    for (const member of node.body as Node[]) {
      if (member.type === 'MethodDefinition') {
        if (member.computed) visit(member.key);
        const start = member.static ? (next(member.start + 6) as Token).start : member.start;
        declared(
          member.value,
          member.kind === 'constructor' ? name : member.computed ? '' : keyName(member),
          start,
          member.kind === 'constructor' && name === '',
        );
        continue;
      }
      if (member.computed) visit(member.key);
      if (member.type !== 'StaticBlock') ends(member);
      (member.static || member.type === 'StaticBlock' ? statics : fields).push(member);
    }
    const outer = own;
    const held = completes;
    completes = false;
    /** Where a field ends without its `;`, as V8's range does. */
    const tail = (field: Node): number => {
      const last = index(field.end) - 1;
      const { type, end } = tokens[last] as Token;
      return field.type !== 'StaticBlock' && type.label === ';'
        ? (tokens[last - 1] as Token).end
        : end;
    };
    const initializer = (
      called: string,
      all: Node[],
      open: (first: Node, at: number) => void,
    ): void => {
      if (all.length === 0) return;
      const first = all[0] as Node;
      const { at } = enter(called, first.start, tail(all[all.length - 1] as Node));
      own.eagerIn = outer;
      open(first, at);
      for (const field of all)
        if (field.type === 'StaticBlock') list(field.body, true);
        else {
          if (!field.computed) gives(null, keyText(field.key), field.value);
          const pending = unnamed;
          unnamed = [];
          naming(() => visit(field.value));
          unnamed = pending;
        }
    };
    // In the first field's value: a field of its own cannot be added to one object twice.
    initializer('<instance_members_initializer>', fields, (first, at) => {
      const { key, value, computed } = first;
      const end = tail(first);
      if (!value) wrap(first.start, end, '', `=(${count(at)},void 0);`);
      else if (!/^(?:Arrow)?Function|^Class/.test(bare(value).type) || bare(value).id)
        counted(value, at);
      // It takes the field's name.
      else if (!computed || bare(key).type === 'Literal') {
        const name = quoted(keyText(bare(key)));
        wrap(value.start, value.end, `(${count(at)},{[${name}]:`, `}[${name}])`, inner);
      } else wrap(first.start, first.end, `#${mark}f=${count(at)};`, '');
    });
    initializer('<static_initializer>', statics, (first, at) =>
      wrap(first.start, first.end, `static{${count(at)}}`, ''),
    );
    completes = held;
    own = outer;
  }
  function declared(node: Node, name: string, start: number, anonymous = false): void {
    closures++;
    const outer = own;
    const held = completes;
    completes = false;
    // V8 parses a function when it is first called, the names around it gone; one called on the spot at once.
    const before = tokens[index(node.start) - 1]?.type.label;
    const lazy = before !== '(' && before !== '!/~';
    const around = { names, unnamed, open };
    if (lazy) {
      names = /^\p{Lu}/u.test(name) ? [{ text: name, enclosing: true }] : [];
      unnamed = [];
      open = 0;
    }
    const { at } = enter(name, start, node.end);
    if (eager.has(node.start)) own.eagerIn = outer;
    for (const parameter of node.params) naming(() => visit(parameter));
    const { body: block } = node;
    if (block.type === 'BlockStatement') {
      let directive: Node | undefined;
      for (const first of block.body) if (typeof first.directive === 'string') directive = first;
      if (directive) wrap(directive.start, directive.end, '', `;${count(at)};`);
      else wrap(block.start, block.start + 1, '', `${count(at)};`);
      list(block.body, true);
    } else {
      counted(block, at);
      visit(block);
    }
    if (lazy) ({ names, unnamed, open } = around);
    if (anonymous && open > 0) unnamed.push(lazy ? own : undefined); // compiled at once: never named so
    completes = held;
    own = outer;
  }

  own = enter('', 0, source.length);
  let directive: Node | undefined;
  for (const first of program.body) if (typeof first.directive === 'string') directive = first;
  // The imports are not statements of the text that runs.
  const first = program.body.find(({ type }: Node) => type !== 'ImportDeclaration');
  if (directive) wrap(directive.start, directive.end, '', `;${counts(own.at)}`);
  else if (first) wrap(first.start, first.end, counts(own.at), '');
  // Comments alone.
  const start = source.startsWith('#!') ? source.search(/[\n\r\u2028\u2029]|$/) + 1 : 0;
  const silent =
    !directive && !first && (options.sourceType === 'module' || start >= source.length);
  if (silent || first || directive) list(program.body, true);
  else wrap(start, source.length, counts(own.at), '');
  return { edits: [outer, inner], functions, counters, silent };
}
