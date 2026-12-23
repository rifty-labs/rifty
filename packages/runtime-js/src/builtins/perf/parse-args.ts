/**
 * `util.parseArgs`: Node v24.16.0's `internal/util/parse_args`, whole. It lives in the perf set
 * (one copy of Node's errors and validators), loaded here as its own instance per process.
 */
import { NotImplementedError, primordials } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { format, inspect } from '@riftydev/io/internal';
import { Buffer } from '../buffer.ts';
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
    buffer: { Buffer },
    util: { format, inspect },
    'internal/options': {
      getOptionValue: (name: string) => (name === '--eval' ? evalSource() : gap(name)),
    },
    'perf/util': { kEmptyObject: Object.freeze({ __proto__: null }) },
    'internal/v8/startup_snapshot': { namespace: { isBuildingSnapshot: () => false } },
    'rifty/io-errors': { kIsNodeError },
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
