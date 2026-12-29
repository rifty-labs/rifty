/** Port of Node.js v24.16.0 `lib/util.js` `getCallSites`, Copyright Node.js contributors, MIT (`generated/node.LICENSE`). */
import { NotImplementedError, loadBuiltin, primordials } from '@riftydev/io';
import { errorSites } from '../../internal/error-stack-hook.ts';
import { nodeStartupOptions } from '../../internal/node-startup-options.ts';
import { ERR_INVALID_ARG_TYPE, validators } from '../../internal/node-validators.ts';

export interface CallSite {
  functionName: string;
  scriptId?: string;
  scriptName: string;
  lineNumber: number;
  columnNumber: number;
  column: number;
}
interface SourceMap {
  findEntry(
    line: number,
    column: number,
  ): { name?: string; originalSource?: string; originalLine: number; originalColumn: number };
}

const { Error: ErrorCtor, ErrorCaptureStackTrace } = primordials as unknown as {
  Error: ErrorConstructor;
  ErrorCaptureStackTrace(target: object, above: unknown): void;
};
/** V8 tells no script's id: a number of its own for each name. Made by its first reader (`members.ts`). */
let scripts: Map<string, string> | undefined;

/** The error's frames below `above`, at least `count` where there are so many. */
function framesBelow(above: unknown, count: number): readonly NodeJS.CallSite[] {
  const limit = Object.getOwnPropertyDescriptor(ErrorCtor, 'stackTraceLimit');
  const holder = {};
  // Twice: a frame of the engine's own, or the loader's, stands between two of the program's at most.
  const value = 2 * count + 2;
  Reflect.defineProperty(ErrorCtor, 'stackTraceLimit', { ...limit, value });
  try {
    ErrorCaptureStackTrace(holder, above);
  } finally {
    if (limit) Reflect.defineProperty(ErrorCtor, 'stackTraceLimit', limit);
    else Reflect.deleteProperty(ErrorCtor, 'stackTraceLimit');
  }
  const sites = errorSites(holder);
  if (sites === undefined)
    throw new NotImplementedError('util.getCallSites', 'this engine gives no call sites');
  return sites;
}

function mapped(site: CallSite): CallSite {
  const { findSourceMap } = loadBuiltin('module') as {
    findSourceMap(name: string): SourceMap | undefined;
  };
  const entry = findSourceMap(site.scriptName)?.findEntry(
    site.lineNumber - 1,
    site.columnNumber - 1,
  );
  if (!entry?.originalSource) return site;
  return {
    __proto__: null,
    functionName: entry.name ?? '',
    scriptName: entry.originalSource,
    lineNumber: entry.originalLine + 1,
    column: entry.originalColumn + 1,
    columnNumber: entry.originalColumn + 1,
  } as unknown as CallSite;
}

export const createGetCallSites = (
  ERR_OUT_OF_RANGE: new (name: string, range: string, value: unknown) => Error,
) =>
  function getCallSites(frameCount: unknown = 10, given?: unknown): CallSite[] {
    let count = frameCount;
    let options = given as { sourceMap?: unknown } | undefined;
    if (options === undefined && typeof count === 'object') {
      options = count as { sourceMap?: unknown };
      count = 10;
    }
    if (options !== undefined) {
      validators.validateObject(options, 'options');
      if (options.sourceMap !== undefined)
        validators.validateBoolean(options.sourceMap, 'options.sourceMap');
    }
    if (typeof count !== 'number') throw new ERR_INVALID_ARG_TYPE('frameCount', 'number', count);
    if (!Number.isInteger(count)) throw new ERR_OUT_OF_RANGE('frameCount', 'an integer', count);
    if (count < 1 || count > 200) throw new ERR_OUT_OF_RANGE('frameCount', '>= 1 && <= 200', count);
    scripts ??= new Map();
    const ids = scripts;
    const sites = framesBelow(getCallSites, count)
      // The stand-in's own frame (`index.ts` `late`).
      .slice(1)
      // Node's trace has neither an awaiting function nor a function of the engine's.
      .filter(
        (site) =>
          !(site as unknown as { isAsync(): boolean }).isAsync() && site.getLineNumber() !== null,
      )
      .slice(0, count)
      .map((site) => {
        const scriptName = site.getFileName() ?? '';
        let scriptId = ids.get(scriptName);
        if (scriptId === undefined) {
          scriptId = `${ids.size + 1}`;
          ids.set(scriptName, scriptId);
        }
        const column = site.getColumnNumber();
        return {
          __proto__: null,
          functionName: site.getFunctionName() ?? '',
          scriptId,
          scriptName,
          lineNumber: site.getLineNumber(),
          columnNumber: column,
          column,
        } as unknown as CallSite;
      });
    const map = options?.sourceMap ?? nodeStartupOptions().sourceMaps;
    return map ? sites.map(mapped) : sites;
  };
