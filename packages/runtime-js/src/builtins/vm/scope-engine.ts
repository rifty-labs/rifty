/**
 * The `rewrite` engine: context scripts run in this realm's own V8, at its speed and with live host
 * objects, after a rewrite that gives them the context's scope (`context-source.ts`,
 * `scope-context.ts`). Its one gap by design: the realm's built-ins are shared (`scope-realm.ts`).
 */

import { NotImplementedError } from '@riftydev/io';
import {
  addMessageRewrite,
  restoreMessage,
  setSourceColumn,
} from '../../internal/error-stack-hook.ts';
import { HostFunction } from '../../internal/host-function.ts';
import { nodeError } from '../../internal/node-validators.ts';
import { rewriteScript } from '../../module-loader/script-rewrite.ts';
import { maskContextText } from '../host-async-hold.ts';
import { sourceColumn } from './callsite-projection.ts';
import { type ContextSource, rewriteContextScript, rewriteIndirectEval } from './context-source.ts';
import { PREFIX, originalMessage, originalText } from './context-text.ts';
import { RUNNER_NAMES, ScopeContext, UNINITIALISED, helperSource } from './scope-context.ts';
import { hostScriptSourceURL } from './script-offsets.ts';
import type { CompiledScript, ContextCodeGeneration, ContextObject, VmEngine } from './types.ts';

/** The two rewrites of a script, last first. */
interface Columns {
  readonly edits: Int32Array;
  readonly shifts: Int32Array;
}

interface Compiled {
  readonly source: ContextSource;
  readonly columns: Columns;
  readonly code: string;
  readonly run: (...args: unknown[]) => unknown;
}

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

/** A script's columns live as long as its closures, which hold them (`RUNNER_NAMES.columns`). */
const ended = new FinalizationRegistry<string>((url) => setSourceColumn(url, undefined));

function sourceColumnOf(columns: Columns) {
  const held = new WeakRef(columns);
  return (line: number, column: number): number => {
    const live = held.deref();
    return live
      ? sourceColumn(live.shifts, line, editedColumn(live.edits, line, column - 1) + 1)
      : column;
  };
}

function contextOf(sandbox: object, codeGeneration?: ContextCodeGeneration): ScopeContext {
  let context = contexts.get(sandbox);
  if (!context) {
    maskContextText(originalText);
    const made: ScopeContext = new ScopeContext(sandbox, codeGeneration, (source) =>
      execute(compiled(source, 'eval'), made, true),
    );
    context = made;
    contexts.set(sandbox, made);
  }
  return context;
}

const PARAMETERS = Object.values(RUNNER_NAMES).join();
const SCOPE = `${PREFIX}w`;

function compile(code: string, script: CompiledScript | undefined): Compiled {
  const { source: text, shifts, mark } = rewriteScript(code, true);
  let source: ContextSource;
  try {
    source = script ? rewriteContextScript(text, mark) : rewriteIndirectEval(text, mark);
  } catch (error) {
    checkSyntax(code);
    throw new NotImplementedError('vm.rewrite.syntax', (error as Error).message);
  }
  const columns = { edits: source.columns, shifts: Int32Array.from(shifts) };
  const url =
    script &&
    hostScriptSourceURL(
      code,
      script.filename,
      script.lineOffset ?? 0,
      script.columnOffset ?? 0,
      sourceColumnOf(columns),
    );
  if (url !== undefined) ended.register(columns, url);
  const { quoted } = source;
  const helpers = source.helpers.map(([kind, name]) => helperSource(kind, name, quoted.has(name)));
  // Read as it is: no assignment to the context's changes it.
  helpers.push('const undefined=void 0;');
  if (quoted.size > 0) helpers.push(`var ${[...quoted].join()};`);
  return {
    source,
    columns,
    code: url === undefined ? source.code : `${source.code}\n//# sourceURL=${url}`,
    run: new HostFunction(
      SCOPE,
      PARAMETERS,
      `with(${SCOPE}){return((${PARAMETERS})=>{${helpers.join('')}return eval(${RUNNER_NAMES.code})})(${PARAMETERS})}\n//# sourceURL=node:vm`,
    ) as Compiled['run'],
  };
}

const parse = new HostFunction(
  RUNNER_NAMES.code,
  RUNNER_NAMES.uninitialised,
  'strict',
  `eval((strict?"'use strict';":"")+"throw ${RUNNER_NAMES.uninitialised};"+${RUNNER_NAMES.code})`,
) as (code: string, stop: symbol, strict: boolean) => void;

const STRICT = /^(?:\s|\/\/.*|\/\*[\s\S]*?\*\/)*(["'])use strict\1/;

function checkSyntax(code: string): void {
  const text = code.replace(/^#!.*/, '');
  try {
    // What stops it before the first statement would end the directives.
    parse(text, UNINITIALISED, STRICT.test(text));
  } catch (error) {
    if (error !== UNINITIALISED) throw error;
  }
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

function compiled(code: string, script: CompiledScript | 'eval'): Compiled {
  const key =
    script === 'eval'
      ? 'eval'
      : `${script.lineOffset ?? 0}/${script.columnOffset ?? 0}/${script.filename ?? ''}`;
  const known = memo.get(code);
  const hit = known?.get(key);
  if (hit && known) {
    memo.delete(code);
    memo.set(code, known);
    return hit;
  }
  const made = compile(code, script === 'eval' ? undefined : script);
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

const CallbackMissing = nodeError(
  TypeError,
  'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING',
  () => 'A dynamic import callback was not specified.',
);
const CallbackMissingFlag = nodeError(
  TypeError,
  'ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING_FLAG',
  () => 'A dynamic import callback was invoked without --experimental-vm-modules',
);

/** Node's `import()` without `--experimental-vm-modules`, which rifty has no counterpart of. */
function importer(callback: boolean | undefined) {
  return async (specifier: unknown, options?: unknown): Promise<never> => {
    void `${specifier}`;
    if (options !== undefined && (typeof options !== 'object' || options === null))
      throw new TypeError('The second argument to import() must be an object');
    throw callback ? new CallbackMissingFlag() : new CallbackMissing();
  };
}

function execute(
  script: Compiled,
  context: ScopeContext,
  deletable: boolean,
  importCallback?: boolean,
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
    import: importer(importCallback),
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

export const scopeEngine: VmEngine = {
  name: 'rewrite',
  checkSyntax,
  initContext(context, codeGeneration) {
    contextOf(context, codeGeneration);
  },
  run(script, context: ContextObject) {
    return execute(compiled(script.code, script), contextOf(context), false, script.importCallback);
  },
  disposeContext(context) {
    contexts.delete(context);
  },
};
