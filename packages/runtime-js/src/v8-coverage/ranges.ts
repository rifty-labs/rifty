/**
 * Which counters V8's block coverage has for a source, and the edits that keep them.
 *
 * After V8 13.6 as Node 24.16.0 carries it (BSD-3-Clause): which syntax has a range and where it starts,
 * `src/parsing/parser-base.h`; which continuation goes, `src/ast/source-range-ast-visitor.cc`; where
 * one counts, `src/interpreter/bytecode-generator.cc`.
 */
import { type Options, Parser, type Token } from 'acorn';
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
  with?: CoveredFunction;
}

export interface CoveragePlan {
  readonly edits: readonly EsmEdit[];
  readonly functions: readonly CoveredFunction[];
  readonly counters: number;
}

/** A line end JSON leaves in a string would move the text's lines. */
const quoted = (text: string): string =>
  JSON.stringify(text).replace(/[\u2028\u2029]/g, (end) => `\\u${end.charCodeAt(0).toString(16)}`);
const FUNCTION = /^(?:Arrow)?Function/;
/** Around each insertion, a space of JavaScript's no source has: `Function.prototype.toString` drops what is between two. */
const EDGE = '\v';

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
  const edits: EsmEdit[] = [];
  const functions: CoveredFunction[] = [];
  const claimed = new Set<number>();
  /** Where a function starts that V8 takes for one called on the spot. */
  const eager = new Set<number>();
  let counters = 0;
  /** Functions, classes and calls of `eval` so far. */
  let closures = 0;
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
  const wrap = (start: number, end: number, open: string, close: string): void => {
    edits.push({ start, end, open: inserted(open), close: inserted(close) });
  };
  const slot = (start: number, end: number): number => {
    own.slots.push({ start, end, at: counters });
    return counters++;
  };
  const claim = (position: number): boolean => {
    if (claimed.has(position)) return false;
    claimed.add(position);
    return true;
  };
  const enter = (name: string, start: number, end: number): CoveredFunction => {
    own = { name, start, end, at: counters++, slots: [] };
    functions.push(own);
    return own;
  };
  /** Around an expression: `(count,expression)`. */
  const counted = (node: Node, at: number): void =>
    wrap(node.start, node.end, `(${count(at)},`, ')');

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
  const list = (statements: readonly Node[], last: boolean): void => {
    let end: Node | undefined;
    // V8 hoists a declaration out of its list, and drops `;`.
    for (const node of statements)
      if (node.type !== 'EmptyStatement' && node.type !== 'FunctionDeclaration') end = node;
    for (const node of statements) statement(node, last && node === end);
  };
  const body = (node: Node, at: number): void => {
    wrap(node.start, node.end, `{${counts(at)}`, '}');
    statement(node, false);
  };

  const expression = (node: Node | null): void => naming(() => visit(node));

  function statement(node: Node, last: boolean): void {
    if (/^(?:Expression|Return|Throw)Statement$|^VariableDeclaration$/.test(node.type)) ends(node);
    switch (node.type) {
      case 'EmptyStatement':
        return;
      case 'BlockStatement':
        after(node, node.end, last);
        list(node.body, true);
        return;
      case 'IfStatement': {
        const { consequent, alternate } = node;
        const { end } = alternate ?? consequent;
        const continues = claim(end) && !last;
        const then = slot(consequent.start, consequent.end);
        const other = alternate ? slot(consequent.end, alternate.end) : 0;
        if (continues) wrap(node.start, node.end, '', `;${counts(slot(end, -1))}`);
        expression(node.test);
        body(consequent, then);
        if (alternate) body(alternate, other);
        return;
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
        const left = continues ? slot(end, -1) : 0;
        if (continues) wrap(node.start, node.end, '', `;${counts(left)}`);
        const before = closures;
        visit(node.init);
        visit(node.left);
        expression(node.right);
        expression(node.test);
        expression(node.update);
        body(node.body, round);
        if (!continues) return;
        const less = `${mark}.k[${base + left}]--`;
        // V8 goes past the count of what follows.
        if (node.type === 'ForInStatement')
          wrap(node.right.start, node.right.end, `new(${mark}.v)(${base + left},(`, `))?.${'ª'}`);
        // With a binding for each round V8 counts what follows by the round, not by the exit.
        else if (node.type === 'ForStatement' && blocked && closures > before) {
          const { test, update } = node;
          if (test) wrap(test.start, test.end, '(', `)||(${less},!1)`);
          if (update) counted(update, left);
          else {
            const paren = tokens[index(node.body.start) - 1] as Token;
            wrap(paren.start, paren.end, count(left), '');
          }
        }
        return;
      }
      case 'ReturnStatement':
      case 'ThrowStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
        // Never counted.
        if (claim(node.end) && !last) slot(node.end, -1);
        expression(node.argument);
        return;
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
        for (const clause of node.cases as Node[]) {
          const at = slot(clause.start, clause.end);
          expression(clause.test);
          let colon = next(clause.test ? clause.test.end : clause.start + 7) as Token;
          while (colon.type.label !== ':') colon = next(colon.end) as Token;
          wrap(colon.start, colon.end, '', counts(at));
          list(clause.consequent, true);
        }
        return;
      }
      case 'TryStatement': {
        const handler = node.handler as Node | null;
        const finalizer = node.finalizer as Node | null;
        after(node, (finalizer ?? (handler as Node)).end, last);
        let final = 0;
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
          list(node.block.body, true);
          visit(handler.param);
          entered(handler.body, at);
        } else {
          claim(node.block.end);
          list(node.block.body, true);
        }
        if (finalizer) entered(finalizer, final);
        return;
      }
      case 'LabeledStatement':
        statement(node.body, last);
        return;
      case 'DebuggerStatement':
        return;
      case 'WithStatement':
        expression(node.object);
        statement(node.body, false);
        return;
      case 'ExpressionStatement':
        expression(node.expression);
        return;
      default:
        visit(node);
    }
  }
  /** A `catch` or `finally` block, counted as entered. */
  function entered(block: Node, at: number): void {
    claim(block.end);
    wrap(block.start, block.start + 1, '', counts(at));
    list(block.body, true);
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
        visit(node.right);
        return;
      }
      case 'ConditionalExpression': {
        let { alternate } = node;
        while (alternate.type === 'ConditionalExpression') alternate = alternate.alternate;
        visit(node.test);
        counted(node.consequent, slot((next(node.test.end) as Token).start, node.consequent.end));
        visit(node.consequent);
        counted(node.alternate, slot((next(node.consequent.end) as Token).start, alternate.end));
        visit(node.alternate);
        return;
      }
      case 'AwaitExpression':
      case 'YieldExpression': {
        const token = next(node.end);
        const position = token?.type.label === ';' ? token.end : node.end;
        if (claim(position))
          wrap(node.start, node.end, `new(${mark}.j)(${base + slot(position, -1)},`, `)?.${'ª'}`);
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
            wrap(node.object.start, node.object.end, `new(${mark}.l)(${base + at},`, `)?.${'ª'}`);
          else if (node.computed) counted(property, at);
          // The name stays the source's, between the quotes.
          else
            edits.push({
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
            wrap(paren.start, paren.end, '', `...(${count(at)},[])`);
          }
        }
        if (node.callee.type === 'FunctionExpression') eager.add(node.callee.start);
        if (node.callee.name === 'eval') closures++;
        visit(node.callee);
        visitAll(node.arguments);
        if (open > 0) unnamed.pop();
        return;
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
      own.with = outer;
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
        wrap(value.start, value.end, `(${count(at)},{[${name}]:`, `}[${name}])`);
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
    if (eager.has(node.start)) own.with = outer;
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
  list(program.body, true);
  return { edits, functions, counters };
}
