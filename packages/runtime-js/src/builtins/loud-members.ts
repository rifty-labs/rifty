/**
 * Named-loud Node members (ADR-0443): a claimed consumer links them by name or
 * binds them at load (vitest 4.1.11, tinyexec 1.3.1), but their real result —
 * host filesystem statistics, V8's heap spaces and flags — has no browser-realm source. Each sits on its Node
 * owner object with Node's descriptor; every call throws, never a value.
 */
import { NotImplementedError } from '@riftydev/io';
import { invalidArgType } from '../internal/node-received.ts';

export function statfsSync(..._args: unknown[]): never {
  throw new NotImplementedError('fs.statfsSync');
}

/** V8's heap spaces: no page reads them. */
export function getHeapSpaceStatistics(): never {
  // `code` here alone: by this name (Bun's too) prom-client's collectDefaultMetrics() leaves the metric out.
  throw Object.assign(new NotImplementedError('v8.getHeapSpaceStatistics'), {
    code: 'ERR_NOT_IMPLEMENTED',
  });
}

/** V8's flags: set as the browser starts, by nothing in a page. */
export function setFlagsFromString(flags: unknown): never {
  if (typeof flags !== 'string') throw invalidArgType('"flags" argument', 'of type string', flags);
  throw new NotImplementedError('v8.setFlagsFromString');
}
