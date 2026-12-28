/** The text of an ES module as one function, by the loader's own rewrite (`transformEsm`). */

import { NotImplementedError } from '@riftydev/io';
import type { Program } from 'acorn';
import { markOf } from '../../module-loader/async-context-rewrite.ts';
import { type TransformResult, transformEsm } from '../../module-loader/esm-ast.ts';
import { collectRoutingEdits } from '../../module-loader/function-construct-sites.ts';
import { moduleSyntaxError } from '../../module-loader/syntax-fault.ts';
import { HASHBANG } from './context-text.ts';
import type { ModuleRequest } from './module-wrap.ts';

export interface ModuleSource {
  readonly transformed: TransformResult;
  readonly requests: readonly ModuleRequest[];
  /** A call with `helperArguments` gives the module's body, as the loader makes its own. */
  readonly source: string;
  /** The body is an `async` function that runs at once; else a generator that instantiates first. */
  readonly direct: boolean;
  /** What stands before the module on its first line. */
  readonly head: string;
  readonly shifts: readonly number[];
  readonly mark: string;
}

/** What `source`'s function takes, in this order. */
const HELPERS = [
  'importStatic',
  'slots',
  'rebuildExports',
  'importMeta',
  'runtimeObject',
  'dynamicImport',
] as const;
export type ModuleHelpers = Readonly<Record<(typeof HELPERS)[number], unknown>>;
export const helperArguments = (helpers: ModuleHelpers): readonly unknown[] =>
  HELPERS.map((name) => helpers[name]);

/** Node keeps an import's attributes apart; the graph under this knows one module per specifier. */
function requestsOf({ body }: Program): ModuleRequest[] {
  const requests = new Map<string, ModuleRequest>();
  for (const node of body) {
    if (!('source' in node) || !node.source) continue;
    const specifier = String(node.source.value);
    const given = (node.attributes ?? []).map(({ key, value }): [string, string] => [
      key.type === 'Identifier' ? key.name : String(key.value),
      String(value.value),
    ]);
    // In V8's order.
    given.sort(([a], [b]) => (a < b ? -1 : 1));
    const attributes = Object.assign(
      Object.create(null) as Record<string, string>,
      Object.fromEntries(given),
    );
    const known = requests.get(specifier);
    if (known && JSON.stringify(known.attributes) !== JSON.stringify(attributes))
      throw new NotImplementedError(
        'vm.SourceTextModule.moduleRequests',
        `'${specifier}' imported with two sets of attributes`,
      );
    if (attributes.type === 'file')
      throw new NotImplementedError('vm.SourceTextModule.attributes.type.file');
    if (!known)
      requests.set(
        specifier,
        Object.freeze(
          Object.assign(Object.create(null) as object, {
            specifier,
            attributes: Object.freeze(attributes),
            phase: 'evaluation',
          }),
        ) as ModuleRequest,
      );
  }
  return [...requests.values()];
}

const SOURCE_PHASE = /\bimport\s+source\s+[\p{ID_Start}$_]|\bimport\s*\.\s*source\b/u;

/** `inContext`: a context's rewrite follows, and does what the routing of `eval` does outside one. */
export function moduleSource(given: string, inContext: boolean): ModuleSource {
  const code = given.replace(/^#!/, HASHBANG);
  let requests: readonly ModuleRequest[] = [];
  let transformed: TransformResult;
  try {
    transformed = transformEsm(code, 'vm:module', false, (program) => {
      requests = Object.freeze(requestsOf(program));
      return inContext ? [] : collectRoutingEdits(program, { evalIn: code, sloppy: false });
    });
  } catch (error) {
    if ((error as { code?: unknown }).code !== 'SYNTAX_ERROR') throw error;
    if (SOURCE_PHASE.test(code))
      throw new NotImplementedError('vm.SourceTextModule.sourcePhaseImports');
    throw moduleSyntaxError(given) ?? new NotImplementedError('vm.host.syntax', String(error));
  }
  const { helpers, body, instantiationBody, asyncContext, columnShifts } = transformed;
  const [open, close] = asyncContext ?? ['', ''];
  const direct = transformed.hasTopLevelAwait && !transformed.needsGeneratorInstantiation;
  const kind = `${transformed.hasTopLevelAwait ? 'async ' : ''}function${direct ? '' : '*'}`;
  const names = HELPERS.map((name) => helpers[name]).join();
  const head = `(function(${names}){"use strict";return ${kind}(){${open}${instantiationBody}${direct ? '' : ' yield;'} ${helpers.rebuildExports}(); `;
  return {
    transformed,
    requests,
    direct,
    head,
    source: `${head}${body}\n${close}}})`,
    // The rewrite counted its first line without the head.
    shifts: columnShifts.map((value, i) =>
      i % 3 === 1 && columnShifts[i - 1] === 1 ? value + head.length : value,
    ),
    mark: markOf(code),
  };
}
