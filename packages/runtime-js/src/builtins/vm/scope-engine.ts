/**
 * The `host` engine: context scripts run in this realm's own V8, at its speed and with live host
 * objects, after a rewrite that gives them the context's scope (`context-source.ts`,
 * `scope-context.ts`). Its one gap by design: the realm's built-ins are shared (`scope-realm.ts`).
 */

import { NotImplementedError } from '@riftydev/io';
import {
  addMessageRewrite,
  restoreMessage,
  setScriptText,
  setSourceColumn,
} from '../../internal/error-stack-hook.ts';
import { HostFunction } from '../../internal/host-function.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { maskContextText } from '../host-async-hold.ts';
import { sourceColumn } from './callsite-projection.ts';
import {
  MAIN_HEAD_LENGTH,
  functionHead,
  mainFunction,
  readArguments,
  unknownBody,
} from './compile-function.ts';
import {
  type ContextSource,
  rewriteContextFunction,
  rewriteContextScript,
  rewriteIndirectEval,
} from './context-source.ts';
import { checkSyntax, unknownSyntax } from './context-syntax.ts';
import { IMPORT, PREFIX, originalMessage, originalText } from './context-text.ts';
import { type Importer, importer } from './import-callback.ts';
import { type ModuleSource, moduleSource } from './module-source.ts';
import { type CompileModule, moduleClasses } from './modules.ts';
import { RUNNER_NAMES, ScopeContext, UNINITIALISED, helperSource } from './scope-context.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import type {
  CompiledScript,
  ContextCodeGeneration,
  ContextObject,
  HostVmEngine,
} from './types.ts';

/** The two rewrites of a script, last first, and its text. */
interface Columns {
  readonly text: string;
  readonly edits: Int32Array;
  readonly shifts: Int32Array;
}

interface Compiled {
  readonly source: ContextSource;
  readonly columns: Columns;
  readonly code: string;
  readonly run: (...args: unknown[]) => unknown;
  readonly module: ModuleSource | undefined;
}

/** What the text of a script is: `code` itself, the body of a function of these parameters, an ES module. */
type Shape = readonly string[] | 'module' | undefined;

addMessageRewrite(originalMessage);

const contexts = new WeakMap<object, ScopeContext>();

/** A column (from 0) of `ContextSource.code` as the source's. */
function editedColumn(columns: Int32Array, line: number, column: number): number {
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

/** A script's columns and text live as long as its closures, which hold them (`RUNNER_NAMES.columns`). */
const ended = new FinalizationRegistry<string>((url) => {
  setSourceColumn(url, undefined);
  setScriptText(url, undefined);
});

/** On the first line stand `head`, part of what the rewrites had, and `before` them their caller's. */
function sourceColumnOf(columns: Columns, head: number, before: number) {
  const held = new WeakRef(columns);
  return (line: number, column: number): number => {
    const live = held.deref();
    if (!live) return column;
    const at = editedColumn(live.edits, line, column - 1 - (line === 1 ? before : 0)) + 1;
    const own = sourceColumn(live.shifts, line, at);
    return line === 1 ? Math.max(own - head, 1) : own;
  };
}

/** The `sourceURL` of a script whose columns were moved; its text is `columns.text`. */
function placed(
  columns: Columns,
  { filename, lineOffset = 0, columnOffset = 0 }: CompiledScript,
  head: number,
  before = 0,
): string | undefined {
  const at = sourceColumnOf(columns, head, before);
  const url = hostScriptSourceURL(columns.text, filename, lineOffset, columnOffset, at);
  if (url !== undefined) {
    const held = new WeakRef(columns);
    setScriptText(url, () => held.deref()?.text);
    ended.register(columns, url);
  }
  return url;
}

function contextOf(sandbox: object, codeGeneration?: ContextCodeGeneration): ScopeContext {
  let context = contexts.get(sandbox);
  if (!context) {
    maskContextText(originalText);
    context = newContext(sandbox, codeGeneration);
  }
  return context;
}

/** Without `sandbox`: a context whose global object is an ordinary one. */
function newContext(sandbox?: object, codeGeneration?: ContextCodeGeneration): ScopeContext {
  const made: ScopeContext = new ScopeContext(sandbox, codeGeneration, (source) =>
    execute(compiled(source, 'eval'), made, true),
  );
  contexts.set(made.sandbox, made);
  return made;
}

const PARAMETERS = Object.values(RUNNER_NAMES).join();
const SCOPE = `${PREFIX}w`;

/** With a `shape` the value of the script is a function. */
function compile(code: string, script: CompiledScript | undefined, shape?: Shape): Compiled {
  const module = shape === 'module' ? moduleSource(code, true) : undefined;
  const params = module ? undefined : (shape as readonly string[] | undefined);
  const head = module?.head ?? (params ? functionHead(params) : '');
  const {
    source: text,
    shifts,
    mark,
  } = module ?? rewriteScript(params ? `${head}${code}\n})` : code, true);
  let source: ContextSource;
  try {
    if (shape) source = rewriteContextFunction(text, mark);
    else source = script ? rewriteContextScript(text, mark) : rewriteIndirectEval(text, mark);
  } catch (error) {
    // `compileFunction` asks the engine itself.
    throw shape ? error : unknownSyntax(code, error, script);
  }
  const columns = { text: code, edits: source.columns, shifts: Int32Array.from(shifts) };
  const url = script && placed(columns, script, head.length);
  const { quoted } = source;
  const helpers = source.helpers.map(([kind, name]) => helperSource(kind, name, quoted.has(name)));
  // Read as it is, unless the code also assigns to it: the scope object lets nothing change it.
  if (!source.natural.has('undefined')) helpers.push('const undefined=void 0;');
  if (quoted.size > 0) helpers.push(`var ${[...quoted].join()};`);
  return {
    source,
    columns,
    module,
    code: url === undefined ? source.code : `${source.code}\n//# sourceURL=${url}`,
    run: new HostFunction(
      SCOPE,
      PARAMETERS,
      `with(${SCOPE}){return((${PARAMETERS})=>{${helpers.join('')}return eval(${RUNNER_NAMES.code})})(${PARAMETERS})}\n//# sourceURL=node:vm`,
    ) as Compiled['run'],
  };
}

/** What a kept script takes in the memo, in characters: a short one is mostly its closures. */
const weight = (code: string): number => code.length + 4096;

/**
 * Compiled scripts by code, then by position: a test runner makes the same scripts anew for every
 * file. The oldest go first past {@link MEMO_LIMIT} characters.
 */
const memo = new Map<string, Map<string, Compiled>>();
const MEMO_LIMIT = 16 << 20;
let memoSize = 0;

function compiled(code: string, script: CompiledScript | 'eval', shape?: Shape): Compiled {
  const key =
    script === 'eval'
      ? 'eval'
      : `${script.lineOffset ?? 0}/${script.columnOffset ?? 0}/${shape === 'module' ? shape : shape ? `(${shape})` : '-'}${script.filename ?? 'evalmachine.<anonymous>'}`;
  const known = memo.get(code);
  const hit = known?.get(key);
  if (hit && known) {
    memo.delete(code);
    memo.set(code, known);
    return hit;
  }
  const made = compile(code, script === 'eval' ? undefined : script, shape);
  if (known) known.set(key, made);
  else memo.set(code, new Map([[key, made]]));
  memoSize += weight(code);
  for (const [oldest, scripts] of memo) {
    if (memoSize <= MEMO_LIMIT) break;
    memo.delete(oldest);
    memoSize -= weight(oldest) * scripts.size;
  }
  return made;
}

function execute(
  script: Compiled,
  context: ScopeContext,
  deletable: boolean,
  importModule: Importer = importer(undefined),
): unknown {
  context.declare(script.source, deletable);
  const { global, scope, record, sandbox, inner, lexicals } = context;
  const values: Record<keyof typeof RUNNER_NAMES, unknown> = {
    record,
    sandbox,
    inner,
    lexicals,
    uninitialised: UNINITIALISED,
    columns: script.columns,
    code: script.code,
    import: importModule,
  };
  const args = (Object.keys(RUNNER_NAMES) as (keyof typeof RUNNER_NAMES)[]).map(
    (name) => values[name],
  );
  try {
    return context.start(() => Reflect.apply(script.run, global, [scope, ...args]));
  } catch (error) {
    restoreMessage(error);
    throw error;
  }
}

function compileInMain(
  code: string,
  params: readonly string[],
  script: CompiledScript,
  importModule: Importer,
): unknown {
  new HostFunction(...params, code); // the body and the parameters by themselves
  const head = functionHead(params);
  const { source, shifts } = rewriteScript(`${head}${code}\n})`, false, IMPORT);
  const columns = { text: code, edits: new Int32Array(), shifts: Int32Array.from(shifts) };
  const url = placed(columns, script, head.length, MAIN_HEAD_LENGTH);
  return mainFunction(source, url, importModule, columns);
}

/** Without a `context` the module runs in the program's own global scope. */
const compileModule: CompileModule = (script, context) => {
  maskContextText(originalText);
  const importModule = importer(script);
  if (context) {
    const made = compiled(script.code, script, 'module');
    const make = execute(made, contextOf(context), false, importModule) as () => unknown;
    return { source: made.module as ModuleSource, importModule, make };
  }
  const source = moduleSource(script.code, false);
  const columns = {
    text: script.code,
    edits: new Int32Array(),
    shifts: Int32Array.from(source.shifts),
  };
  const url = placed(columns, script, source.head.length, MAIN_HEAD_LENGTH);
  const make = mainFunction(source.source, url, importModule, columns);
  return { source, importModule, make };
};

export const scopeEngine: HostVmEngine = {
  name: 'host',
  checkSyntax(script) {
    try {
      checkSyntax(script.code);
    } catch (refused) {
      // Only for the place.
      compile(script.code, script);
      throw refused;
    }
  },
  initContext(context, codeGeneration) {
    contextOf(context, codeGeneration);
  },
  createGlobal(codeGeneration) {
    maskContextText(originalText);
    return newContext(undefined, codeGeneration).global as ContextObject;
  },
  run(script, context: ContextObject) {
    return execute(compiled(script.code, script), contextOf(context), false, importer(script));
  },
  compileFunction(given, names, options, mainLoader, caller, contextEngine) {
    const { code, params, context, script } = readArguments(given, names, options, mainLoader);
    if (context && contextEngine().name !== 'host')
      throw new NotImplementedError('vm.compileFunction.parsingContext');
    maskContextText(originalText);
    const importModule = importer(script);
    try {
      const made = context
        ? execute(compiled(code, script, params), contextOf(context), false, importModule)
        : compileInMain(code, params, script, importModule);
      script.referrer = made as (...args: unknown[]) => unknown;
      return script.referrer as (...args: unknown[]) => unknown;
    } catch (error) {
      throw unknownBody(code, params, error, script, caller);
    }
  },
  modules: (contextEngine) => moduleClasses(contextEngine, compileModule),
  disposeContext(context) {
    contexts.delete(context);
  },
};
