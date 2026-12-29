/**
 * Node global alias and the composition's fetch globals (ADR-0541, ADR-0622).
 *
 * (Node v24 does NOT expose a global `scheduler` — `require('node:timers/
 * promises').scheduler` is the only surface — so we deliberately do not install
 * one; doing so would diverge from real Node.)
 */

import { installDomException } from '../internal/dom-exception.ts';
import { proxyIdentity } from '../internal/proxy-identity.ts';
import { type FetchTarget, type NodeFetch, installFetchGlobals } from './fetch-globals.ts';
import { installPerformance } from './perf_hooks.ts';

/** Install the Node global alias and `fetch` (Node's or its absence) before guest entry. */
export function installWebGlobals(
  fetch: NodeFetch,
  target: Record<string, unknown> = globalThis,
): void {
  // Before any guest `Proxy`: `util.types.isProxy` answers from what this records.
  if (target === globalThis) proxyIdentity();
  if (target === globalThis) installPerformance();
  if (target === globalThis) installDomException();
  target.global = target;
  if (typeof target.fetch === 'function') installFetchGlobals(fetch, target as FetchTarget);
}
