import { evaluateNodeZlib } from './generated/node-streams.js';
import { zlibConstants } from './zlib-constants.ts';

/** What Node's lib/zlib.js runs on: a stream core's loader and the process it was created over. */
export interface NodeZlibCore {
  readonly load: (id: string) => unknown;
  readonly process: object;
}

/**
 * `require('zlib')` on a core: Node's lib/zlib.js over the engine `binding` (runtime-js
 * `zlib-engine`, ADR-0573) and Node's whole constants table, anew per call. Only what composes
 * zlib imports this: the core alone carries neither (ADR-0616).
 */
export function createNodeZlib(core: NodeZlibCore, binding: object): Record<string, unknown> {
  const internalBinding = (id: string): unknown => {
    if (id === 'zlib') return binding;
    if (id === 'constants') return { zlib: zlibConstants() };
    throw new Error(`node-zlib: no internalBinding ${id}`);
  };
  return evaluateNodeZlib(core.load, internalBinding, core.process);
}
