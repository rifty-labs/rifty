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
import { isOneFunction } from './compile-function.ts';
import {
  boundNames,
  callsEval,
  declaredFunction,
  eachChild,
  hoistedNames,
  isErrorHook,
  isProperty,
  lexicalNames,
} from './context-names.ts';
import { END, HOOK_END, PREFIX, trivia } from './context-text.ts';
import { type EditedSource, SourceEdits } from './source-edits.ts';

/** How a helper uses its name: read (also after `new`, as a shorthand value), `typeof`, call, assign. */
export type HelperKind = 'g' | 'n' | 'h' | 't' | 'c' | 's' | 'S';

export interface LexicalName {
  readonly name: string;
  readonly constant: boolean;
}

export interface ContextSource extends EditedSource {
  /** Top-level `var` names, and functions, in Node's order of declaration. */
  readonly vars: readonly string[];
  readonly functions: readonly string[];
  readonly lexicals: readonly LexicalName[];
  readonly helpers: readonly (readonly [HelperKind, string])[];
}

const EQUALS = new RegExp(`${trivia()}=`, 'y');
/** What opens a `switch`, after its value. */
const BRACE = new RegExp(`${trivia(')')}\\{`, 'y');

/** What the caller of a direct `eval` passes about the place of the call. */
export const EvalSite = { strict: 1, inFunction: 2, sloppyThis: 4 } as const;

interface Scope {
  readonly names: Set<string>;
  readonly parent: Scope | undefined;
  readonly isFunction: boolean;
  /** A simple `catch` parameter: a declaration of the name goes past it. */
  readonly passed?: boolean | undefined;
  /** Names may also come from a `with` object, or a variable a direct `eval` declared. */
  readonly opaque?: 'with' | 'eval' | undefined;
}

/** `sloppyThis`: the nearest `this` is a sloppy function's, the host global after a bare call. */
interface Place {
  readonly scope: Scope | undefined;
  readonly strict: boolean;
  readonly sloppyThis: boolean;
}

/** `mark`: the name the async context rewrite (`script-rewrite.ts`), run before, reads its cell by. */
export function rewriteContextScript(source: string, mark?: string): ContextSource {
  return new Rewriter(source, 'script', mark).run();
}

/** One function (`functionHead` and its body) as a script: its value. */
export function rewriteContextFunction(source: string, mark?: string): ContextSource {
  const rewriter = new Rewriter(source, 'script', mark);
  if (!isOneFunction(rewriter.program, source)) throw new SyntaxError('The body ends its function');
  return rewriter.run();
}

/** The code of an indirect `eval`: a script whose `let`, `const` and classes are its own. */
export function rewriteIndirectEval(source: string, mark?: string): ContextSource {
  return new Rewriter(source, 'eval', mark).run();
}

/** The code of a direct `eval` in a context script; its declarations in `vars` / `functions`. `around`: what a block function gives way to. */
export function rewriteDirectEval(
  source: string,
  site: number,
  around: readonly string[],
  mark?: string,
): ContextSource {
  return new Rewriter(source, site, mark, around).run();
}

class Rewriter {
  readonly #source: string;
  readonly #mark: string | undefined;
  readonly program: Program;
  /** A direct `eval`'s place; it has no helpers per name. */
  readonly #site: number | undefined;
  readonly #script: boolean;
  readonly #strict: boolean;
  /** Declarations go to the context: a script, or a sloppy `eval` outside any function. */
  readonly #global: boolean;
  readonly #mayEval: boolean;
  readonly #vars = new Set<string>();
  readonly #around: readonly string[];
  /** Block functions V8 would hoist: whether the name becomes the context's. */
  readonly #blockFunctions = new Map<AnyNode, boolean>();
  readonly #lexicals: LexicalName[] = [];
  readonly #edits: SourceEdits;
  readonly #helpers = new Map<string, readonly [HelperKind, string]>();
  /** The parts of a `new` callee: a call there needs parentheses (`new $rvmn_a()()`). */
  readonly #newTargets = new Set<AnyNode>();

  constructor(
    source: string,
    kind: 'script' | 'eval' | number,
    mark: string | undefined,
    around: readonly string[] = [],
  ) {
    this.#around = around;
    const site = typeof kind === 'number' ? kind : undefined;
    this.#source = source;
    this.#edits = new SourceEdits(source);
    this.#mark = mark;
    this.#site = site;
    this.#script = kind === 'script';
    this.program = parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowSuperOutsideMethod: site !== undefined,
      checkPrivateFields: site === undefined,
      // Allows `new.target`; the `return` it allows too is for the engine to refuse.
      ...(((site ?? 0) & EvalSite.inFunction) !== 0 ? { sourceType: 'commonjs' } : {}),
    });
    this.#strict =
      ((site ?? 0) & EvalSite.strict) !== 0 || hasUseStrict(this.program.body as AnyNode[]);
    this.#global = this.#script || (!this.#strict && ((site ?? 0) & EvalSite.inFunction) === 0);
    this.#mayEval = source.includes('eval');
  }

  /** The last argument of `$rvm.d`: what `eval` declares can be deleted. */
  get #deletable(): string {
    return this.#script ? '' : ',1';
  }

  run(): ContextSource {
    const body = this.program.body as AnyNode[];
    const functions = new Set<string>();
    const blocks = new Set<string>();
    const top: Scope | undefined = this.#script
      ? undefined
      : {
          names: new Set(),
          parent: undefined,
          isFunction: false,
          opaque: this.#site === undefined ? undefined : 'eval',
        };
    const kept = new Set(this.#around);
    lexicalNames(body, (name, constant) => {
      kept.add(name);
      if (top) top.names.add(name);
      else this.#lexicals.push({ name, constant });
    });
    hoistedNames(body, this.#strict, (name, kind, node) => {
      if (!this.#global) top?.names.add(name);
      else if (kind !== 'block') {
        if (kind === 'function') functions.add(name);
        this.#vars.add(name);
      } else {
        this.#blockFunctions.set(node, !kept.has(name));
        if (!kept.has(name)) blocks.add(name);
      }
    });

    const place: Place = {
      scope: top,
      strict: this.#strict,
      sloppyThis: ((this.#site ?? 0) & EvalSite.sloppyThis) !== 0,
    };
    const start = /^#!.*(?:\r\n|[\n\r\u2028\u2029]|$)/.exec(this.#source)?.[0].length ?? 0;
    if (this.#strict && this.#script) this.#edits.insert(start, '"use strict";');
    if (this.#global) {
      // `var`: an empty completion value. The renamed declaration is hoisted, so it exists here.
      for (const name of functions)
        this.#edits.insert(
          start,
          `var ${PREFIX}v=${PREFIX}.d("${name}",${PREFIX}f_${name}${this.#deletable});`,
        );
    }
    this.#edits.separate(body);
    for (const statement of body) this.#topStatement(statement, place);
    return {
      ...this.#edits.apply(),
      vars: [...new Set([...this.#vars, ...blocks])],
      functions: [...functions],
      lexicals: this.#lexicals,
      helpers: [...this.#helpers.values()],
    };
  }

  #helper(kind: HelperKind, name: string): string {
    const helper = `${PREFIX}${kind}_${name}`;
    this.#helpers.set(helper, [kind, name]);
    return helper;
  }

  /** Where a free `name` is found: `undefined` for a local one. */
  #free(name: string, scope: Scope | undefined): 'context' | 'with' | 'eval' | undefined {
    let opaque: 'with' | 'eval' | undefined;
    for (let at = scope; at; at = at.parent) {
      if (at.names.has(name)) return undefined;
      if (at.opaque) opaque = opaque === 'with' ? 'with' : at.opaque;
    }
    if (opaque) this.#edits.natural.add(name);
    return opaque ?? 'context';
  }

  #topStatement(statement: AnyNode, place: Place): void {
    if (!this.#global) {
      this.#walk(statement, place);
      return;
    }
    const declared = declaredFunction(statement);
    if (declared) {
      this.#edits.replace(declared.id, `${PREFIX}f_${declared.id.name}`);
      this.#function(declared, place);
      return;
    }
    if (this.#script) {
      if (statement.type === 'ClassDeclaration' && statement.id) {
        this.#edits.insert(statement.start, `var ${PREFIX}v=${PREFIX}.l("${statement.id.name}",`);
        this.#class(statement, place);
        this.#edits.insert(statement.end, ');');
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
    EQUALS.lastIndex = name.end;
    const end = EQUALS.test(this.#source) ? EQUALS.lastIndex : value.start;
    const lines = this.#source.slice(name.start, end).replace(/[^\n\r\u2028\u2029]/g, '');
    this.#edits.replace({ start: name.start, end }, text + lines);
    this.#edits.insert(end, ''); // the column there is the value's
  }

  #topLexical(node: VariableDeclaration, place: Place): void {
    // A space: `let[a]` has none.
    this.#edits.replace({ start: node.start, end: node.start + node.kind.length }, 'var ');
    for (const { id, init, start, end } of node.declarations) {
      if (id.type === 'Identifier') {
        const open = `${PREFIX}v=${PREFIX}.l("${id.name}",`;
        if (init) {
          this.#open(id, init, open);
          this.#named(id.name, init, place);
          this.#edits.insert(end, ')');
        } else this.#edits.replace({ start, end }, `${open}void 0)`);
        continue;
      }
      const names: string[] = [];
      boundNames(id, (name) => names.push(name));
      this.#edits.insert(start, `${PREFIX}v=(${PREFIX}.L(${JSON.stringify(names)}),`);
      this.#pattern(id, place);
      if (init) this.#walk(init, place);
      this.#edits.insert(end, ')');
    }
  }

  /** A `var` whose names are the context's. */
  #globalVar(node: VariableDeclaration, place: Place, loopTarget: boolean): void {
    const [only] = node.declarations;
    if (loopTarget && only) {
      this.#edits.replace({ start: node.start, end: node.start + 3 }, '');
      this.#pattern(only.id, place);
      return;
    }
    this.#edits.insert(node.start + 3, ' ');
    for (const { id, init, start, end } of node.declarations) {
      if (!init) this.#edits.replace({ start, end }, `${PREFIX}v`);
      // A `with` object or a `catch` parameter of the name takes the value; `eval` has no helpers.
      else if (
        id.type !== 'Identifier' ||
        this.#site !== undefined ||
        this.#free(id.name, place.scope) !== 'context'
      ) {
        this.#edits.insert(start, `${PREFIX}v=(`);
        this.#pattern(id, place);
        this.#walk(init, place);
        this.#edits.insert(end, ')');
      } else {
        this.#open(id, init, `${PREFIX}v=${this.#setter(id.name, place)}`);
        this.#named(id.name, init, place);
        this.#edits.insert(end, ')');
      }
    }
  }

  /** The opening of an assignment to the context's `name`. */
  #setter(name: string, place: Place): string {
    return `${this.#helper(place.strict ? 'S' : 's', name)}(`;
  }

  /** `value` as the right side of an assignment to `name`, which names an anonymous function. */
  #named(name: string, value: Expression, place: Place): void {
    if (!isAnonymousFunction(value)) {
      this.#walk(value, place);
      return;
    }
    this.#edits.insert(value.start, name === '__proto__' ? '{["__proto__"]:' : `{${name}:`);
    this.#walk(value, place);
    this.#edits.insert(value.end, `}["${name}"]${END}`);
  }

  #assignment(node: AssignmentExpression, place: Place): void {
    const { left, right } = node;
    if (left.type !== 'Identifier') {
      this.#pattern(left, place);
      const hook = left.type === 'MemberExpression' && isErrorHook(left);
      if (hook) this.#edits.insert(right.start, `${PREFIX}.p((`);
      this.#walk(right, place);
      if (hook) this.#edits.insert(right.end, HOOK_END);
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
      this.#pattern(left, place);
      this.#walk(right, place);
      return;
    }
    // The text of the target stays, as a comment: lines and `toString` keep it.
    this.#edits.insert(node.start, `${this.#setter(left.name, place)}/*`);
    this.#edits.insert(equals + 1, '*/');
    this.#named(left.name, right, place);
    this.#edits.insert(node.end, `${END})`);
  }

  #identifier(node: Identifier, place: Place, kind: HelperKind = 'g'): void {
    const { name } = node;
    if (name === this.#mark) {
      this.#edits.replace(node, `${PREFIX}.a`);
      return;
    }
    const free = this.#free(name, place.scope);
    if (free === undefined) return;
    // A name an enclosing `with` or `eval` may hold is found through the scope chain. So is `eval`,
    // which strict code may not assign to as the quoted form does.
    if (free !== 'context' || name === 'undefined' || name === 'eval') return;
    if (kind === 'g' && this.#newTargets.has(node))
      this.#edits.replace(node, `(${this.#helper('n', name)}())`, name);
    else
      this.#edits.replace(
        node,
        `${this.#helper(kind, name)}()`,
        kind === 'g' || kind === 'c' ? name : undefined,
      );
  }

  #typeof(name: Identifier, node: AnyNode, place: Place): void {
    const free = this.#free(name.name, place.scope);
    if (free === undefined) return;
    if (free === 'context' && name.name !== 'eval') {
      this.#identifier(name, place, 't');
      return;
    }
    this.#edits.insert(node.start, `${PREFIX}.y(`);
    this.#edits.insert(name.start, `(${PREFIX}.v(),`);
    this.#edits.insert(name.end, `${END})${END})`);
  }

  #call(node: CallExpression, place: Place): void {
    const { callee } = node;
    if (callee.type !== 'Identifier') this.#walk(callee, place);
    else {
      const free = this.#free(callee.name, place.scope);
      const [first] = node.arguments;
      // Stays a direct `eval`: the record tells the scope proxy to give it the realm's.
      if (
        callee.name === 'eval' &&
        free !== undefined &&
        first &&
        first.type !== 'SpreadElement' &&
        !node.optional
      ) {
        this.#edits.evals = true;
        let site = 0;
        if (place.strict) site |= EvalSite.strict;
        if (enclosingFunction(place.scope) || ((this.#site ?? 0) & EvalSite.inFunction) !== 0)
          site |= EvalSite.inFunction;
        if (place.sloppyThis) site |= EvalSite.sloppyThis;
        this.#edits.insert(node.start, `(${PREFIX}.D(eval)?`);
        // Two: the argument may be a sequence, whose own parentheses stay outside.
        this.#edits.insert(first.start, `${PREFIX}.e(${site}${this.#blocksAround(place)})((`);
        this.#walk(first, place);
        this.#edits.insert(first.end, `${END})${END})`);
        for (const argument of node.arguments.slice(1)) this.#walk(argument, place);
        this.#edits.insert(node.end, `${END}:0)`);
        return;
      }
      if (free === 'context' && callee.name !== 'eval')
        this.#identifier(callee, place, node.optional ? 'g' : 'c');
      else if (free === 'eval' || (free === 'context' && callee.name === 'eval')) {
        // Found on the scope object, the callee would get it as `this`.
        this.#edits.insert(callee.start, `${PREFIX}.k(`);
        this.#edits.insert(callee.end, `,"${callee.name}"${node.optional ? ',1' : ''}${END})`);
      }
    }
    for (const argument of node.arguments) this.#walk(argument, place);
  }

  /** For an `eval` that declares on the context: what the blocks around it declare. */
  #blocksAround({ scope }: Place): string {
    const names: string[] = [];
    for (let at = scope; at; at = at.parent) {
      if (at.isFunction) return '';
      if (!at.passed) names.push(...at.names);
    }
    return names.length > 0 ? `,${JSON.stringify(names)}` : '';
  }

  #member(node: MemberExpression, place: Place, read: boolean): void {
    const { object, property } = node;
    const constructed =
      read &&
      object.type !== 'Super' &&
      isProperty(node, 'constructor') &&
      // Wrapped, the start of `a?.b.constructor` would no longer skip its end.
      !hasOptionalLink(object);
    // In parentheses in a `new`, and where it would join a keyword (`return[].constructor`).
    const apart = this.#newTargets.has(node) || /[a-z]/.test(this.#source[object.start - 1] ?? '');
    if (constructed) this.#edits.insert(object.start, `${apart ? `(${END}` : ''}${PREFIX}.o(`);
    this.#walk(object, place);
    if (constructed) this.#edits.insert(object.end, `${END})${apart ? `${END})` : ''}`);
    if (node.computed) this.#walk(property, place);
  }

  /** A binding or assignment pattern: its names stay, its defaults and keys are expressions. */
  #pattern(node: Pattern, place: Place): void {
    switch (node.type) {
      case 'Identifier':
        if (this.#free(node.name, place.scope)) this.#edits.natural.add(node.name);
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
    const parameters = new Set<string>();
    if (node.type === 'FunctionExpression' && node.id) parameters.add(node.id.name);
    if (!arrow) parameters.add('arguments');
    for (const param of node.params) boundNames(param, (name) => parameters.add(name));
    const scope: Scope = {
      names: parameters,
      parent: place.scope,
      isFunction: true,
      opaque: !strict && this.#mayEval && callsEval(node as AnyNode) ? 'eval' : undefined,
    };
    const inner = { scope, strict, sloppyThis: arrow ? place.sloppyThis : !strict };
    // A default does not see the body's names.
    for (const param of node.params) this.#pattern(param, inner);
    if (!body) {
      this.#walk(node.body, inner);
      return;
    }
    const names = new Set<string>();
    hoistedNames(body, strict, (name) => names.add(name));
    lexicalNames(body, (name) => names.add(name));
    this.#edits.separate(body);
    for (const statement of body) this.#walk(statement, { ...inner, scope: block(scope, names) });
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
        hoistedNames(statements, true, (name) => own.add(name));
        lexicalNames(statements, (name) => own.add(name));
        const scope: Scope = { names: own, parent: outer.scope, isFunction: true };
        this.#edits.separate(statements);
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
    this.#edits.separate(statements);
    for (const statement of statements) {
      const declared = declaredFunction(statement);
      if (!declared) continue;
      const { name } = declared.id;
      names.add(name);
      if (!this.#blockFunctions.get(declared)) continue;
      // Its value is the completion value of a script, as V8 has it.
      const value = this.#script ? '' : `var ${PREFIX}v=`;
      // An assignment to the `var` of that name: a setter hears of it.
      this.#edits.insert(declared.start, `${value}${PREFIX}.S("${name}",${name});`);
    }
    const inner = { ...place, scope: block(place.scope, names) };
    for (const part of parts) this.#walk(part, inner);
  }

  /**
   * Opens a block with a `let` for each of its functions V8 would hoist, `undefined` without any:
   * the `var` V8 makes for one would be found before the context's.
   */
  #withoutVars(statements: readonly AnyNode[]): string | undefined {
    const names = new Set<string>();
    for (const statement of statements) {
      const declared = declaredFunction(statement);
      if (declared && this.#blockFunctions.has(declared)) names.add(declared.id.name);
    }
    names.delete('let');
    return names.size > 0 ? `{let ${[...names].join()};{` : undefined;
  }

  #walk(node: AnyNode, place: Place): void {
    switch (node.type) {
      case 'Identifier':
        this.#identifier(node, place);
        return;
      case 'ThisExpression':
        if (place.sloppyThis)
          this.#edits.replace(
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
        if (node.value.name === 'undefined' || node.value.name === 'eval') return;
        if (this.#free(node.value.name, place.scope) !== 'context') return;
        this.#edits.insert(node.start, `${node.value.name}:`);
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
          if (node.operator === 'delete') {
            this.#pattern(node.argument, place);
            return;
          }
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
        this.#edits.replace({ start: node.start, end: node.start + 6 }, `${PREFIX}j`);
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
      case 'BlockStatement': {
        const statements = node.body as AnyNode[];
        const open = this.#withoutVars(statements);
        if (open) this.#edits.insert(node.start + 1, open);
        this.#block(statements, statements, place);
        if (open) this.#edits.insert(node.end - 1, '}}');
        return;
      }
      case 'IfStatement':
        this.#walk(node.test, place);
        for (const branch of [node.consequent, node.alternate]) {
          if (!branch) continue;
          const open = this.#withoutVars([branch]);
          if (open) this.#edits.insert(branch.start, open);
          if (branch.type === 'FunctionDeclaration') this.#block([branch], [branch], place);
          else this.#walk(branch, place);
          if (open) this.#edits.insert(branch.end, '}}');
        }
        return;
      case 'SwitchStatement': {
        const statements = node.cases.flatMap((clause) => clause.consequent as AnyNode[]);
        const open = this.#withoutVars(statements);
        // The value stays outside the `let`: `{const $rvmd=(value);{let g;{switch($rvmd){…}}}`.
        if (open)
          this.#edits.replace({ start: node.start, end: node.start + 6 }, `{const ${PREFIX}d=`);
        this.#walk(node.discriminant, place);
        if (open) {
          BRACE.lastIndex = node.discriminant.end;
          BRACE.test(this.#source);
          this.#edits.insert(BRACE.lastIndex - 1, `;${open}switch(${PREFIX}d)`);
        }
        this.#block(statements, node.cases, place);
        if (open) this.#edits.insert(node.end, '}}}');
        return;
      }
      case 'CatchClause': {
        const names = new Set<string>();
        if (node.param) boundNames(node.param, (name) => names.add(name));
        const passed = node.param?.type === 'Identifier';
        const inner = { ...place, scope: { ...block(place.scope, names), passed } };
        if (node.param) this.#pattern(node.param, inner);
        if (node.param?.type === 'Identifier')
          this.#edits.insert(node.body.start + 1, `${PREFIX}.m(${node.param.name});`);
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
