/**
 * What `node-assert.js` carries beside Node v24.16.0's `lib/assert.js` and `lib/internal/assert/*`: their
 * inputs from outside the generated set. No import of a value: the generator prints this file into
 * that one, and the runtime hands its own parts over ({@link AssertHost}).
 */
import type { ErrorPlace } from '../../internal/error-stack-hook.ts';

/** `node:assert`. */
export interface AssertModule {
  readonly strict: AssertModule;
}

interface AssertProcess {
  readonly env: object;
  readonly stderr: object;
  readonly _exiting?: boolean;
  readonly noDeprecation?: boolean;
  emitWarning(...args: unknown[]): void;
}

/** The runtime's parts, by reference. */
export interface AssertHost {
  readonly primordials: typeof import('@riftydev/io').primordials;
  /** The built-in, for what esbuild prints: a program may have replaced its own by now. */
  readonly Object: ObjectConstructor;
  /** Of the program that runs now. */
  readonly process: () => AssertProcess;
  readonly nodeInternals: (id: 'internal/errors' | 'internal/validators') => object;
  readonly inspect: unknown;
  readonly types: object;
  readonly comparisons: object;
  readonly Parser: unknown;
  readonly getColorDepth: () => number;
  /** Where V8 made an error whose stack nothing has read. */
  readonly errorPlace: (error: object) => ErrorPlace | undefined;
  /** A file of the program, as Node decodes a module. */
  readonly readText: (path: string) => string;
  readonly sourceMaps: {
    readonly getSourceMapsSupport: () => { readonly enabled: boolean };
    readonly findSourceMap: (name: string) => object | undefined;
    readonly getSourceLine: (map: object, source: string, line: number) => string | undefined;
  };
}

export type CreateNodeAssert = (
  primordials: AssertHost['primordials'],
  internalBinding: (id: string) => unknown,
  bind: (id: string) => unknown,
  process: AssertProcess,
) => (id: string) => unknown;

interface TextPrimordials {
  readonly RegExpPrototypeSymbolReplace: (re: RegExp, text: string, to: string) => string;
  readonly RegExpPrototypeSymbolSplit: (re: RegExp, text: string) => readonly string[];
}

export function openAssert(create: CreateNodeAssert, host: AssertHost): AssertModule {
  const { RegExpPrototypeSymbolReplace, RegExpPrototypeSymbolSplit } =
    host.primordials as typeof host.primordials & TextPrimordials;
  const { sourceMaps } = host;

  function textOf({ text, name }: ErrorPlace): string | undefined {
    if (typeof text === 'function') return text();
    if (typeof text !== 'number') return text;
    try {
      const now = RegExpPrototypeSymbolReplace(/^#!.*/, host.readText(name), '');
      // Another length: not the text that runs.
      return now.length === text ? now : undefined;
    } catch {
      return undefined;
    }
  }

  /** Whether the place of the last error is known. */
  let known = false;
  const internalBindings: Readonly<Record<string, unknown>> = {
    types: host.types,
    errors: {
      getErrorSourcePositions(error: object) {
        known = false;
        const place = host.errorPlace(error);
        if (place === undefined) return {};
        let sourceLine: string | undefined;
        if (!sourceMaps.getSourceMapsSupport().enabled) {
          const text = textOf(place);
          if (text === undefined) return {};
          const lines = RegExpPrototypeSymbolSplit(/\r\n|[\n\r\u2028\u2029]/, text);
          sourceLine = lines[place.line - 1];
          if (sourceLine === undefined) return {};
        }
        known = true;
        return {
          sourceLine,
          scriptResourceName: place.name,
          lineNumber: place.line,
          startColumn: place.column - 1,
        };
      },
    },
  };
  const bindings: Readonly<Record<string, unknown>> = {
    'internal/deps/acorn/acorn/dist/acorn': { Parser: host.Parser },
    'internal/errors': host.nodeInternals('internal/errors'),
    'internal/process/warning': {
      emitWarningSync: (...args: unknown[]) => host.process().emitWarning(...args),
    },
    // A text rifty does not have takes Node's way for a source its maps do not have.
    'internal/source_map/source_map_cache': {
      getSourceMapsSupport: () => (known ? sourceMaps.getSourceMapsSupport() : { enabled: true }),
      findSourceMap: (name: string) => (known ? sourceMaps.findSourceMap(name) : undefined),
      getSourceLine: sourceMaps.getSourceLine,
    },
    'internal/tty': { getColorDepth: host.getColorDepth },
    'internal/util/comparisons': host.comparisons,
    'internal/util/inspect': { inspect: host.inspect },
    'internal/util/types': host.types,
    'internal/validators': host.nodeInternals('internal/validators'),
  };
  const load = create(
    host.primordials,
    (id) => internalBindings[id],
    (id) => bindings[id],
    // Programs of a shared realm have one module and a process each.
    {
      get env() {
        return host.process().env;
      },
      get stderr() {
        return host.process().stderr;
      },
      get _exiting() {
        return host.process()._exiting === true;
      },
      get noDeprecation() {
        return host.process().noDeprecation === true;
      },
      emitWarning: (...args) => host.process().emitWarning(...args),
    },
  );
  return load('assert') as AssertModule;
}
