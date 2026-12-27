import { sourceURLOf } from '../builtins/vm/callsite-projection.ts';
import {
  type Compilation,
  HOLDS_COMPILATION,
  ownScriptURL,
  setCompilation,
  setModuleFrames,
} from '../internal/error-stack-hook.ts';
import { HostFunction } from '../internal/host-function.ts';
import { CHILD_GLOBALS } from './cjs-source-rewrite.ts';
import { embedderScope } from './embedder-scope.ts';
import { type Undo, original } from './esm-edits.ts';

// biome-ignore lint/security/noGlobalEval: validated CJS function bodies need native source coordinates.
const indirectEval = eval;
const objectDefineProperty = Object.defineProperty;
type Factory = (...args: unknown[]) => unknown;

/**
 * A first-line `-->` (behind whitespace or one-line block comments) is a
 * comment only at the start of input or after a line terminator; behind the
 * shared-line prefix it would be an operator. `//>` is the same comment.
 */
const LEADING_HTML_CLOSE =
  /^(?:[\t\v\f \u00a0\ufeff\p{Zs}]|\/\*(?:[^*\n\r\u2028\u2029]|\*(?!\/))*\*\/)*-->/u;

function asWrappedBody(source: string): string {
  const lead = LEADING_HTML_CLOSE.exec(source)?.[0];
  if (lead === undefined) return source;
  return `${source.slice(0, lead.length - 3)}//>${source.slice(lead.length)}`;
}

/** Its own scope: a closure of {@link compileCjsFactory} would hold the module's bytecode. */
const ranText = (script: string, start: number, length: number, undo: Undo) => () =>
  original(script, undo, start, start + length);

/** Node's CommonJS wrapper parameters, in its order. */
const NODE_WRAPPER = 'exports,require,module,__filename,__dirname';
const NODE_PARAMS = NODE_WRAPPER.split(',');

/**
 * The source alone must be a function body (Node compileFunction): only then are its braces its
 * own, so no `}` of it can close the wrapper and run a line outside it.
 */
export function assertCjsFunctionBody(source: string, filename: string): void {
  new HostFunction(...NODE_PARAMS, `${source}\n//# sourceURL=${sourceURLOf(filename)}`);
}

/**
 * Node's `compileFunction` wrapper keeps every source line where it is. The
 * anonymous indirect-eval prefix shares the source's first line, so every
 * line keeps its native number; line 1's columns are read back behind the
 * prefix (`setModuleFrames`). The factory takes Node's five
 * wrapper arguments (its `arguments`); rifty's loader helpers are closed over
 * from `helpers`. Named as V8 renders Node's nameless wrapper called on
 * `module.exports`: `Object.<anonymous>`. `undo`: of the rewrite `source` is.
 */
export function compileCjsFactory(
  helpers: readonly string[],
  source: string,
  filename: string,
  childGlobal?: object,
  shifts: readonly number[] = [],
  bodyChecked = false,
  undo: Undo = [],
): (...helperValues: unknown[]) => Factory {
  // The wrapper text is never part of this check. `bodyChecked`: the source passed it ahead.
  if (!bodyChecked) assertCjsFunctionBody(source, filename);
  const body = asWrappedBody(source);
  // Child aliases are bound after the body so adding one costs no source columns.
  // V8 infers "eval" for the anonymous factory on the ordinary indirect-eval path.
  const returned = childGlobal ? 'this.eval=' : 'return    '; // Same width: line-1 columns match.
  const scope = embedderScope(source);
  const head = scope ? `with(arguments[${helpers.length}])${returned}` : returned;
  const tail = childGlobal ? `;let ${CHILD_GLOBALS}=this.globals;return this.eval;` : '';
  const [open, close] = HOLDS_COMPILATION;
  const wrapper = `function(${NODE_WRAPPER}){`;
  const prefix = `${open}(function(${helpers.join(',')}){${head}${wrapper}`;
  const url = ownScriptURL(sourceURLOf(filename));
  // V8 keeps the string it compiled as the script's own: no copy of it.
  const script = `${prefix}${body}\n}${tail}})${close}\n//# sourceURL=${url}`;
  const compilation: Compilation = { text: ranText(script, prefix.length, body.length, undo) };
  const outer = indirectEval(script)(compilation) as (...helperValues: unknown[]) => Factory;
  setModuleFrames(url, filename, source, prefix.length, shifts);
  setCompilation(url, compilation);
  return (...helperValues) => {
    const factory = childGlobal
      ? outer.call({ __proto__: null, globals: childGlobal }, ...helperValues, scope)
      : outer(...helperValues, scope);
    objectDefineProperty(factory, 'name', { value: 'Object.<anonymous>' });
    return factory;
  };
}
