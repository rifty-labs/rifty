/**
 * `util.parseArgs`: Node v24.16.0's `internal/util/parse_args`, whole. It lives in the perf set
 * (one copy of Node's errors and validators), loaded here as its own instance. What it reads of
 * rifty: the active process's `argv` and whether it runs `-e`.
 */
import { NotImplementedError, primordials } from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { format, inspect } from '@riftydev/io/internal';
import { Buffer } from '../buffer.ts';
import { runningEvalSource } from '../fatal-report.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { publicNodeProcess } from '../process-public.ts';
import createNodePerf from './generated/node-perf.js';

const gap = (id: string): never => {
  throw new NotImplementedError(`util.parseArgs.${id}`);
};
const bindings: Readonly<Record<string, unknown>> = {
  buffer: { Buffer },
  util: { format, inspect },
  'internal/options': {
    getOptionValue(name: string) {
      if (name !== '--eval') return gap(name);
      // A same-realm child runs a file, whatever its parent runs.
      return sameRealmCallbacks() ? '' : runningEvalSource();
    },
  },
  'perf/util': { kEmptyObject: Object.freeze({ __proto__: null }) },
  'internal/v8/startup_snapshot': { namespace: { isBuildingSnapshot: () => false } },
  'rifty/io-errors': { kIsNodeError },
};
const process = {
  get argv(): unknown {
    return (publicNodeProcess() as { argv: unknown }).argv;
  },
};

export const parseArgs = createNodePerf(
  primordials,
  gap,
  (id) => bindings[id] ?? gap(id),
  process,
)('internal/util/parse_args/parse_args').parseArgs as (config?: object) => {
  values: Record<string, unknown>;
  positionals: string[];
  tokens?: object[];
};
