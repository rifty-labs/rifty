/**
 * Source of a `vm` context script, rewritten so the host's own V8 runs it against a context
 * (`scope-engine.ts` supplies the names used here, all spelled `$rvm…`):
 * - a free name is read, called, tested by `typeof` and assigned through a helper of its own, which
 *   looks in the context, never in the host's global scope;
 * - top-level `var`, functions, `let`, `const` and classes land in the context;
 * - what sloppy code could take from the host global (`this` of a bare call, `eval`, `.constructor`
 *   of a function, `import()`) goes to the context's.
 *
 * Edits only insert text or replace one name, and add no line: positions map back (`columns`) and
 * `context-text.ts` undoes them in a function's source text.
 */

import type {
  AnyNode,
  AssignmentExpression,
  CallExpression,
  Class,
  Expression,
  Function as FunctionNode,
  Identifier,
  MemberExpression,
  Pattern,
  Program,
  VariableDeclaration,
} from 'acorn';
import { parse } from 'acorn';
import { END, PREFIX } from './context-text.ts';

/** How a helper uses its name: read (also after `new`, as a shorthand value), `typeof`, call, assign. */
export type HelperKind = 'g' | 'n' | 'h' | 't' | 'c' | 's' | 'S';

export interface LexicalName {
  readonly name: string;
  readonly constant: boolean;
}

export interface ContextSource {
  readonly code: string;
  /** Top-level `var` names, and functions, in Node's order of declaration. */
  readonly vars: readonly string[];
  readonly functions: readonly string[];
  readonly lexicals: readonly LexicalName[];
  readonly helpers: readonly (readonly [HelperKind, string])[];
  /** Per edit: line, first and end column in `code`, first and end column in the source (from 0). */
  readonly columns: Int32Array;
}

/** A column (from 0) of `ContextSource.code` as the source's. */
export function editedColumn(columns: Int32Array, line: number, column: number): number {
  let low = 0;
  let high = columns.length / 5;
  while (low < high) {
    const middle = (low + high) >> 1;
    const at = columns[middle * 5] as number;
    if (at < line || (at === line && (columns[middle * 5 + 1] as number) <= column))
      low = middle + 1;
    else high = middle;
  }
  const edit = (low - 1) * 5;
  if (edit < 0 || columns[edit] !== line) return column;
  const end = columns[edit + 2] as number;
  // A call of a helper's result is placed at its parenthesis, a call of a name at the name.
  return column <= end
    ? (columns[edit + 3] as number)
    : column - end + (columns[edit + 4] as number);
}

/** What the caller of a direct `eval` passes about the place of the call. */
export const EvalSite = { strict: 1, inFunction: 2, sloppyThis: 4 } as const;

interface Scope {
  readonly names: Set<string>;
  readonly parent: Scope | undefined;
  readonly isFunction: boolean;
  /** Names may also come from a `with` object, or a variable a direct `eval` declared. */
  readonly opaque?: 'with' | 'eval' | undefined;
}

/** `sloppyThis`: the nearest `this` is a sloppy function's, the host global after a bare call. */
interface Place {
  readonly scope: Scope | undefined;
  readonly strict: boolean;
  readonly sloppyThis: boolean;
}

interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** `mark`: the name the async context rewrite (`script-rewrite.ts`), run before, reads its cell by. */
export function rewriteContextScript(source: string, mark?: string): ContextSource {
  return new Rewriter(source, 'script', mark).run();
}

/** The code of an indirect `eval`: a script whose `let`, `const` and classes are its own. */
export function rewriteIndirectEval(source: string, mark?: string): ContextSource {
  return new Rewriter(source, 'eval', mark).run();
}

/** The code of a direct `eval` in a context script; its declarations in `vars` / `functions`. */
export function rewriteDirectEval(source: string, site: number, mark?: string): ContextSource {
  return new Rewriter(source, site, mark).run();
}

class Rewriter {
  readonly #source: string;
  readonly #mark: string | undefined;
  readonly #program: Program;
  /** A direct `eval`'s place; it has no helpers per name. */
  readonly #site: number | undefined;
  readonly #script: boolean;
  readonly #strict: boolean;
  /** Declarations go to the context: a script, or a sloppy `eval` outside any function. */
  readonly #global: boolean;
  readonly #mayEval: boolean;
  readonly #edits: Edit[] = [];
  readonly #helpers = new Map<string, readonly [HelperKind, string]>();
  /** The parts of a `new` callee: a call there needs parentheses (`new $rvmn_a()()`). */
  readonly #newTargets = new Set<AnyNode>();

  constructor(source: string, kind: 'script' | 'eval' | number, mark: string | undefined) {
    const site = typeof kind === 'number' ? kind : undefined;
    this.#source = source;
    this.#mark = mark;
    this.#site = site;
    this.#script = kind === 'script';
    this.#program = parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowSuperOutsideMethod: site !== undefined,
    });
    this.#strict =
      ((site ?? 0) & EvalSite.strict) !== 0 || hasUseStrict(this.#program.body as AnyNode[]);
    this.#global = this.#script || (!this.#strict && ((site ?? 0) & EvalSite.inFunction) === 0);
    this.#mayEval = source.includes('eval');
  }

  run(): ContextSource {
    const body = this.#program.body as AnyNode[];
    const vars = new Set<string>();
    const functions = new Set<string>();
    const lexicals: LexicalName[] = [];
    const top: Scope | undefined = this.#script
      ? undefined
      : {
          names: new Set(),
          parent: undefined,
          isFunction: false,
          opaque: this.#site === undefined ? undefined : 'eval',
        };
    hoistedNames(body, (name, kind) => {
      if (kind === 'block' && this.#strict) return;
      if (!this.#global) top?.names.add(name);
      else if (kind === 'function') functions.add(name);
      else vars.add(name);
    });
    if (top) lexicalNames(body, (name) => top.names.add(name));
    else lexicalNames(body, (name, constant) => lexicals.push({ name, constant }));

    const place: Place = {
      scope: top,
      strict: this.#strict,
      sloppyThis: ((this.#site ?? 0) & EvalSite.sloppyThis) !== 0,
    };
    const start = /^#!.*(?:\r\n|[\n\r\u2028\u2029]|$)/.exec(this.#source)?.[0].length ?? 0;
    if (this.#strict && this.#script) this.#insert(start, '"use strict";');
    if (this.#global) {
      // `var`: an empty completion value. The renamed declaration is hoisted, so it exists here.
      for (const name of functions)
        this.#insert(start, `var ${PREFIX}v=${PREFIX}.d("${name}",${PREFIX}f_${name});`);
    }
    for (const statement of body) this.#topStatement(statement, place);
    const { code, columns } = this.#apply();
    return {
      code,
      vars: [...vars],
      functions: [...functions],
      lexicals,
      helpers: [...this.#helpers.values()],
      columns,
    };
  }

  #insert(at: number, text: string): void {
    this.#edits.push({ start: at, end: at, text });
  }

  #replace(node: AnyNode, text: string): void {
    this.#edits.push({ start: node.start, end: node.end, text });
  }

  #helper(kind: HelperKind, name: string): string {
    const helper = `${PREFIX}${kind}_${name}`;
    this.#helpers.set(helper, [kind, name]);
    return helper;
  }

  #apply(): { code: string; columns: Int32Array } {
    // Stable: at one position, openers were pushed outermost first and closers innermost first.
    const edits = this.#edits.sort((a, b) => a.start - b.start);
    const columns = new Int32Array(edits.length * 5);
    const source = this.#source;
    const newline = /\r\n|[\n\r\u2028\u2029]/g;
    let code = '';
    let cursor = 0;
    let line = 1;
    let lineStart = 0;
    let generatedLineStart = 0;
    let next = newline.exec(source);
    edits.forEach((edit, index) => {
      code += source.slice(cursor, edit.start);
      while (next && next.index + next[0].length <= edit.start) {
        line += 1;
        lineStart = next.index + next[0].length;
        // Text since the last edit is the source's own.
        generatedLineStart = code.length - (edit.start - lineStart);
        next = newline.exec(source);
      }
      const from = code.length - generatedLineStart;
      code += edit.text;
      const to = code.length - generatedLineStart;
      columns.set([line, from, to, edit.start - lineStart, edit.end - lineStart], index * 5);
      cursor = edit.end;
    });
    return { code: code + source.slice(cursor), columns };
  }

  /** Where a free `name` is found: `undefined` for a local one. */
  #free(name: string, scope: Scope | undefined): 'context' | 'with' | 'eval' | undefined {
    let opaque: 'with' | 'eval' | undefined;
    for (let at = scope; at; at = at.parent) {
      if (at.names.has(name)) return undefined;
      if (at.opaque) opaque = opaque === 'with' ? 'with' : at.opaque;
    }
    return opaque ?? 'context';
  }

  #topStatement(statement: AnyNode, place: Place): void {
    if (!this.#global) {
      this.#walk(statement, place);
      return;
    }
    if (statement.type === 'FunctionDeclaration' && statement.id) {
      this.#replace(statement.id, `${PREFIX}f_${statement.id.name}`);
      this.#function(statement, place);
      return;
    }
    if (this.#script) {
      if (statement.type === 'ClassDeclaration' && statement.id) {
        this.#insert(statement.start, `var ${PREFIX}v=${PREFIX}.l("${statement.id.name}",`);
        this.#class(statement, place);
        this.#insert(statement.end, ');');
        return;
      }
      if (statement.type === 'VariableDeclaration' && statement.kind !== 'var') {
        this.#topLexical(statement, place);
        return;
      }
    }
    this.#walk(statement, place);
  }

  /** Replaces `name =` before `value`, up to the `=`: `value` may be in parentheses. */
  #open(name: AnyNode, value: AnyNode, text: string): void {
    const equals = /(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*=/y;
    equals.lastIndex = name.end;
    const end = equals.test(this.#source) ? equals.lastIndex : value.start;
    const lines = this.#source.slice(name.start, end).replace(/[^\n\r\u2028\u2029]/g, '');
    this.#edits.push({ start: name.start, end, text: text + lines });
  }

  #topLexical(node: VariableDeclaration, place: Place): void {
    this.#edits.push({ start: node.start, end: node.start + node.kind.length, text: 'var' });
    for (const { id, init, start, end } of node.declarations) {
      if (id.type === 'Identifier') {
        const open = `${PREFIX}v=${PREFIX}.l("${id.name}",`;
        if (init) {
          this.#open(id, init, open);
          this.#named(id.name, init, place);
          this.#insert(end, ')');
        } else this.#edits.push({ start, end, text: `${open}void 0)` });
        continue;
      }
      const names: string[] = [];
      boundNames(id, (name) => names.push(name));
      this.#insert(start, `${PREFIX}v=(${PREFIX}.L(${JSON.stringify(names)}),`);
      this.#pattern(id, place);
      if (init) this.#walk(init, place);
      this.#insert(end, ')');
    }
  }

  /** A `var` whose names are the context's. */
  #globalVar(node: VariableDeclaration, place: Place, loopTarget: boolean): void {
    const [only] = node.declarations;
    if (loopTarget && only) {
      this.#edits.push({ start: node.start, end: node.start + 3, text: '' });
      this.#pattern(only.id, place);
      return;
    }
    for (const { id, init, start, end } of node.declarations) {
      if (id.type !== 'Identifier') {
        this.#insert(start, `${PREFIX}v=(`);
        this.#pattern(id, place);
        if (init) this.#walk(init, place);
        this.#insert(end, ')');
      } else if (init) {
        this.#open(id, init, `${PREFIX}v=${this.#setter(id.name, place)}`);
        this.#named(id.name, init, place);
        this.#insert(end, ')');
      } else this.#edits.push({ start, end, text: `${PREFIX}v` });
    }
  }

  /** The opening of an assignment to the context's `name`. */
  #setter(name: string, place: Place): string {
    // Only a script has helpers per name.
    if (this.#site !== undefined) return `${PREFIX}.S("${name}",`;
    return `${this.#helper(place.strict ? 'S' : 's', name)}(`;
  }

  /** `value` as the right side of an assignment to `name`, which names an anonymous function. */
  #named(name: string, value: Expression, place: Place): void {
    if (!isAnonymousFunction(value)) {
      this.#walk(value, place);
      return;
    }
    this.#insert(value.start, `{["${name}"]:`);
    this.#walk(value, place);
    this.#insert(value.end, `}["${name}"]`);
  }

  #assignment(node: AssignmentExpression, place: Place): void {
    const { left, right } = node;
    if (left.type !== 'Identifier') {
      this.#pattern(left, place);
      this.#walk(right, place);
      return;
    }
    const equals = this.#source.indexOf('=', left.end);
    const comment = /\/[/*]/.test(this.#source.slice(node.start, equals));
    if (
      node.operator !== '=' ||
      this.#site !== undefined ||
      this.#free(left.name, place.scope) !== 'context' ||
      comment
    ) {
      this.#walk(right, place);
      return;
    }
    // The text of the target stays, as a comment: lines and `toString` keep it.
    this.#insert(node.start, `${this.#setter(left.name, place)}/*`);
    this.#insert(equals + 1, '*/');
    this.#named(left.name, right, place);
    this.#insert(node.end, `${END})`);
  }

  #identifier(node: Identifier, place: Place, kind: HelperKind = 'g'): void {
    const { name } = node;
    if (name === this.#mark) {
      this.#replace(node, `${PREFIX}.a`);
      return;
    }
    const free = this.#free(name, place.scope);
    if (free === undefined) return;
    if (name === 'eval') {
      this.#replace(node, `${PREFIX}.E`);
      return;
    }
    // A name an enclosing `with` or `eval` may hold is found through the scope chain.
    if (free !== 'context') return;
    if (name === 'undefined' && kind === 'g') {
      this.#replace(node, `${PREFIX}u`);
      return;
    }
    if (kind === 'g' && this.#newTargets.has(node)) {
      this.#replace(node, `(${this.#helper('n', name)}())`);
      return;
    }
    this.#replace(node, `${this.#helper(kind, name)}()`);
  }

  #typeof(name: Identifier, node: AnyNode, place: Place): void {
    const free = this.#free(name.name, place.scope);
    if (free === undefined) return;
    if (free === 'context' || name.name === 'eval') {
      this.#identifier(name, place, 't');
      return;
    }
    this.#insert(node.start, `${PREFIX}.y(`);
    this.#insert(name.start, `(${PREFIX}.v(),`);
    this.#insert(name.end, `${END})${END})`);
  }

  #call(node: CallExpression, place: Place): void {
    const { callee } = node;
    if (callee.type !== 'Identifier') this.#walk(callee, place);
    else {
      const free = this.#free(callee.name, place.scope);
      const [first] = node.arguments;
      if (callee.name === 'eval' && free !== undefined) {
        // Stays a direct `eval`: `eval` itself is the engine's, by the scope proxy.
        if (first && first.type !== 'SpreadElement' && !node.optional) {
          let site = 0;
          if (place.strict) site |= EvalSite.strict;
          if (enclosingFunction(place.scope) || ((this.#site ?? 0) & EvalSite.inFunction) !== 0)
            site |= EvalSite.inFunction;
          if (place.sloppyThis) site |= EvalSite.sloppyThis;
          this.#insert(first.start, `${PREFIX}.e((`);
          this.#walk(first, place);
          this.#insert(first.end, `${END}),${site})`);
          for (const argument of node.arguments.slice(1)) this.#walk(argument, place);
          return;
        }
        this.#identifier(callee, place);
      } else if (free === 'context') this.#identifier(callee, place, node.optional ? 'g' : 'c');
      else if (free === 'eval') {
        // Found on the scope object, the callee would get it as `this`.
        this.#insert(callee.start, `${PREFIX}.k(`);
        this.#insert(callee.end, `,"${callee.name}"${END})`);
      }
    }
    for (const argument of node.arguments) this.#walk(argument, place);
  }

  #member(node: MemberExpression, place: Place, read: boolean): void {
    const { object, property } = node;
    const constructed =
      read &&
      object.type !== 'Super' &&
      (node.computed
        ? property.type === 'Literal' && property.value === 'constructor'
        : property.type === 'Identifier' && property.name === 'constructor') &&
      // Wrapped, the start of `a?.b.constructor` would no longer skip its end.
      !hasOptionalLink(object);
    const inNew = this.#newTargets.has(node);
    if (constructed) this.#insert(object.start, `${inNew ? `(${END}` : ''}${PREFIX}.o(`);
    this.#walk(object, place);
    if (constructed) this.#insert(object.end, `${END})${inNew ? `${END})` : ''}`);
    if (node.computed) this.#walk(property, place);
  }

  /** A binding or assignment pattern: its names stay, its defaults and keys are expressions. */
  #pattern(node: Pattern, place: Place): void {
    switch (node.type) {
      case 'Identifier':
        return;
      case 'ObjectPattern':
        for (const property of node.properties) {
          if (property.type === 'RestElement') this.#pattern(property.argument, place);
          else {
            if (property.computed) this.#walk(property.key, place);
            this.#pattern(property.value, place);
          }
        }
        return;
      case 'ArrayPattern':
        for (const element of node.elements) if (element) this.#pattern(element, place);
        return;
      case 'AssignmentPattern':
        this.#pattern(node.left, place);
        this.#walk(node.right, place);
        return;
      case 'RestElement':
        this.#pattern(node.argument, place);
        return;
      case 'MemberExpression':
        this.#member(node, place, false);
        return;
    }
  }

  #function(node: FunctionNode, place: Place): void {
    const body = node.body.type === 'BlockStatement' ? (node.body.body as AnyNode[]) : undefined;
    const strict = place.strict || (body !== undefined && hasUseStrict(body));
    const arrow = node.type === 'ArrowFunctionExpression';
    const names = new Set<string>();
    if (node.type === 'FunctionExpression' && node.id) names.add(node.id.name);
    if (!arrow) names.add('arguments');
    for (const param of node.params) boundNames(param, (name) => names.add(name));
    if (body) {
      hoistedNames(body, (name, kind) => {
        if (kind !== 'block' || !strict) names.add(name);
      });
      lexicalNames(body, (name) => names.add(name));
    }
    const scope: Scope = {
      names,
      parent: place.scope,
      isFunction: true,
      opaque: !strict && this.#mayEval && callsEval(node as AnyNode) ? 'eval' : undefined,
    };
    const inner = { scope, strict, sloppyThis: arrow ? place.sloppyThis : !strict };
    for (const param of node.params) this.#pattern(param, inner);
    if (body) for (const statement of body) this.#walk(statement, inner);
    else this.#walk(node.body, inner);
  }

  #class(node: Class, place: Place): void {
    const names = new Set<string>(node.id ? [node.id.name] : []);
    const outer = { ...place, scope: block(place.scope, names), strict: true };
    if (node.superClass) this.#walk(node.superClass, outer);
    // A field or static block is a function of its own, with its own `this`.
    const inner = { ...outer, sloppyThis: false };
    for (const member of node.body.body) {
      if (member.type === 'StaticBlock') {
        const own = new Set<string>();
        const statements = member.body as AnyNode[];
        hoistedNames(statements, (name) => own.add(name));
        lexicalNames(statements, (name) => own.add(name));
        const scope: Scope = { names: own, parent: outer.scope, isFunction: true };
        for (const statement of statements) this.#walk(statement, { ...inner, scope });
        continue;
      }
      if (member.computed) this.#walk(member.key, outer);
      if (member.type === 'MethodDefinition') this.#function(member.value, outer);
      else if (member.value) {
        const scope: Scope = { names: new Set(), parent: outer.scope, isFunction: true };
        this.#walk(member.value, { ...inner, scope });
      }
    }
  }

  #block(statements: readonly AnyNode[], parts: readonly AnyNode[], place: Place): void {
    const names = new Set<string>();
    lexicalNames(statements, (name) => names.add(name));
    for (const statement of statements)
      if (statement.type === 'FunctionDeclaration' && statement.id) names.add(statement.id.name);
    const inner = { ...place, scope: block(place.scope, names) };
    // Annex B: a sloppy block function is the context's too once the declaration is reached.
    if (this.#global && !place.strict && !enclosingFunction(place.scope))
      for (const statement of statements)
        if (statement.type === 'FunctionDeclaration' && statement.id)
          this.#insert(
            statement.start,
            `var ${PREFIX}v=${PREFIX}.d("${statement.id.name}",${statement.id.name});`,
          );
    for (const part of parts) this.#walk(part, inner);
  }

  #walk(node: AnyNode, place: Place): void {
    switch (node.type) {
      case 'Identifier':
        this.#identifier(node, place);
        return;
      case 'ThisExpression':
        if (place.sloppyThis)
          this.#replace(
            node,
            this.#newTargets.has(node) ? `(${END}${PREFIX}.T(this))` : `${PREFIX}.T(this)`,
          );
        return;
      case 'MemberExpression':
        this.#member(node, place, true);
        return;
      case 'Property':
        if (node.computed) this.#walk(node.key, place);
        if (!node.shorthand) {
          this.#walk(node.value, place);
          return;
        }
        if (node.value.type !== 'Identifier') return;
        if (node.value.name === 'eval' || this.#free(node.value.name, place.scope) !== 'context')
          return;
        this.#insert(node.start, `${node.value.name}:`);
        this.#identifier(node.value, place, 'h');
        return;
      case 'LabeledStatement':
        this.#walk(node.body, place);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
      case 'MetaProperty':
        return;
      case 'UnaryExpression':
        if (node.argument.type === 'Identifier') {
          if (node.operator === 'typeof') {
            this.#typeof(node.argument, node, place);
            return;
          }
          if (node.operator === 'delete') return;
        }
        if (node.operator === 'delete' && node.argument.type === 'MemberExpression') {
          this.#member(node.argument, place, false);
          return;
        }
        break;
      case 'UpdateExpression':
        this.#pattern(node.argument as Pattern, place);
        return;
      case 'CallExpression':
        this.#call(node, place);
        return;
      case 'NewExpression': {
        let target: AnyNode = node.callee;
        for (; target.type === 'MemberExpression'; target = target.object)
          this.#newTargets.add(target);
        this.#newTargets.add(target);
        break;
      }
      case 'TaggedTemplateExpression':
        if (node.tag.type === 'Identifier' && this.#free(node.tag.name, place.scope) === 'context')
          this.#identifier(node.tag, place, 'c');
        else this.#walk(node.tag, place);
        this.#walk(node.quasi, place);
        return;
      case 'AssignmentExpression':
        this.#assignment(node, place);
        return;
      case 'ImportExpression':
        this.#edits.push({ start: node.start, end: node.start + 6, text: `${PREFIX}j` });
        this.#walk(node.source, place);
        if (node.options) this.#walk(node.options, place);
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        this.#function(node, place);
        return;
      case 'ClassDeclaration':
      case 'ClassExpression':
        this.#class(node, place);
        return;
      case 'WithStatement':
        this.#walk(node.object, place);
        this.#walk(node.body, {
          ...place,
          scope: { names: new Set(), parent: place.scope, isFunction: false, opaque: 'with' },
        });
        return;
      case 'BlockStatement':
        this.#block(node.body as AnyNode[], node.body as AnyNode[], place);
        return;
      case 'SwitchStatement':
        this.#walk(node.discriminant, place);
        this.#block(
          node.cases.flatMap((clause) => clause.consequent as AnyNode[]),
          node.cases,
          place,
        );
        return;
      case 'CatchClause': {
        const names = new Set<string>();
        if (node.param) boundNames(node.param, (name) => names.add(name));
        const inner = { ...place, scope: block(place.scope, names) };
        if (node.param) this.#pattern(node.param, inner);
        if (node.param?.type === 'Identifier')
          this.#insert(node.body.start + 1, `${PREFIX}.m(${node.param.name});`);
        this.#walk(node.body, inner);
        return;
      }
      case 'ForStatement': {
        const inner = { ...place, scope: loopScope(node.init, place.scope) };
        eachChild(node, (child) => this.#walk(child, inner));
        return;
      }
      case 'ForInStatement':
      case 'ForOfStatement': {
        const inner = { ...place, scope: loopScope(node.left, place.scope) };
        if (node.left.type !== 'VariableDeclaration') this.#pattern(node.left, inner);
        else if (node.left.kind === 'var' && this.#isGlobalVar(place))
          this.#globalVar(node.left, inner, true);
        else this.#walk(node.left, inner);
        this.#walk(node.right, inner);
        this.#walk(node.body, inner);
        return;
      }
      case 'VariableDeclaration':
        if (node.kind === 'var' && this.#isGlobalVar(place)) {
          this.#globalVar(node, place, false);
          return;
        }
        for (const { id, init } of node.declarations) {
          this.#pattern(id, place);
          if (init) this.#walk(init, place);
        }
        return;
    }
    eachChild(node, (child) => this.#walk(child, place));
  }

  #isGlobalVar(place: Place): boolean {
    return this.#global && !enclosingFunction(place.scope);
  }
}

const block = (parent: Scope | undefined, names: Set<string>): Scope => ({
  names,
  parent,
  isFunction: false,
});

function loopScope(head: AnyNode | null | undefined, parent: Scope | undefined): Scope {
  const names = new Set<string>();
  if (head?.type === 'VariableDeclaration') lexicalNames([head], (name) => names.add(name));
  return block(parent, names);
}

function enclosingFunction(scope: Scope | undefined): boolean {
  for (let at = scope; at; at = at.parent) if (at.isFunction) return true;
  return false;
}

function hasUseStrict(body: readonly AnyNode[]): boolean {
  return body.some(
    (node) => node.type === 'ExpressionStatement' && node.directive === 'use strict',
  );
}

function isFunctionNode(node: AnyNode): boolean {
  return (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  );
}

function hasOptionalLink(expression: AnyNode): boolean {
  let at = expression;
  while (at.type === 'MemberExpression' || at.type === 'CallExpression') {
    if (at.optional) return true;
    at = at.type === 'MemberExpression' ? at.object : at.callee;
  }
  return false;
}

function isAnonymousFunction(node: Expression): boolean {
  return (
    node.type === 'ArrowFunctionExpression' ||
    ((node.type === 'FunctionExpression' || node.type === 'ClassExpression') && !node.id)
  );
}

function eachChild(node: AnyNode, visit: (child: AnyNode) => void): void {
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

/** A direct `eval` in this function itself; one in a nested function declares there. */
function callsEval(node: AnyNode): boolean {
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

function boundNames(pattern: Pattern, add: (name: string) => void): void {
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

/** `var`-scoped names of a function or script body: `var`, functions, functions in blocks. */
function hoistedNames(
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
    } else if (node.type !== 'ClassDeclaration' && node.type !== 'ExpressionStatement')
      eachChild(node, (child) => {
        if (NESTED_STATEMENT.test(child.type)) hoistedNames([child], add, false);
      });
  }
}

function lexicalNames(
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
