/**
 * `util.parseArgs`: Node v24.16.0's `internal/util/parse_args`, whole. It lives in the perf set,
 * loaded here as its own instance per process.
 */
import { NotImplementedError, nodeInternals, primordials } from '@riftydev/io';
import createNodePerf from './generated/node-perf.js';

const gap = (id: string): never => {
  throw new NotImplementedError(`util.parseArgs.${id}`);
};

export type ParseArgs = (config?: object) => {
  values: Record<string, unknown>;
  positionals: string[];
  tokens?: object[];
};

/** Over `argv()` of one process and the `-e` source it runs (`''`: a file). */
export function createParseArgs(argv: () => unknown, evalSource: () => string): ParseArgs {
  const bindings: Readonly<Record<string, unknown>> = {
    'internal/options': {
      getOptionValue: (name: string) => (name === '--eval' ? evalSource() : gap(name)),
    },
    'internal/errors': nodeInternals('internal/errors'),
    'perf/util': { kEmptyObject: Object.freeze({ __proto__: null }) },
    'internal/validators': nodeInternals('internal/validators'),
  };
  const process = {
    get argv() {
      return argv();
    },
  };
  return createNodePerf(
    primordials,
    gap,
    (id) => bindings[id] ?? gap(id),
    process,
  )('internal/util/parse_args/parse_args').parseArgs as ParseArgs;
}
