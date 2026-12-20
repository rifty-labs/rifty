import { evaluateNodeZlib } from './node/generated/node-zlib.js';
import { zlibConstants } from './node/zlib-constants.ts';

/** What Node's lib/zlib.js runs on: a stream core's loader and the process it was created over. */
export interface NodeZlibCore {
  readonly load: (id: string) => unknown;
  readonly process: object;
}

/**
 * `require('zlib')` on a core: Node's lib/zlib.js over the engine `binding` (runtime-js
 * `zlib-engine`, ADR-0573) and Node's whole constants table, anew per call. Only what composes
 * zlib imports this (`@riftydev/io/internal/zlib`; the isolate guest's one bundle through
 * `./streams/node`): io's root and stream host do not, so no bundle or dev server puts it beside the
 * core (ADR-0616). `primordials`: io's one object, which the core was created over; the caller's, not
 * imported, so this file shares no module with the root and io's `dist` splits off no chunk for it.
 */
export function createNodeZlib(
  core: NodeZlibCore,
  binding: object,
  primordials: object,
): Record<string, unknown> {
  // An argument, not a named const: a dev transform's keepNames would define its `name` at the
  // guest's first require, through whatever the guest made of `Object.prototype` (parity
  // `zlib/intrinsics`).
  return evaluateNodeZlib(
    core.load,
    (id: string): unknown => {
      if (id === 'zlib') return binding;
      if (id === 'constants') return { zlib: zlibConstants() };
      throw new Error(`node-zlib: no internalBinding ${id}`);
    },
    core.process,
    primordials,
  );
}
