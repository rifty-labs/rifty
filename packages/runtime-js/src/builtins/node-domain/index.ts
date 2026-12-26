/** `require('domain')`: `domain.ts` and Node's `lib/domain.js`, one file its first load reads (ADR-0640, ADR-0672). */
import { NotImplementedError, nodeEventsShared, primordials, registerBuiltin } from '@riftydev/io';
import { asyncContext, asyncLocalStorage, enqueueMicrotask } from '@riftydev/io/internal';
import { nodeError } from '../../internal/node-validators.ts';
import { sameRealmCallbacks } from '../process-bootstrap-identity.ts';
import { exitStateOf, isRiftyProcessExit } from '../process-lifecycle-events.ts';
import { publicNodeProcess } from '../process-public.ts';
import { nodeDomainOver } from './from-file.ts';

/** The next `require('domain')` makes the module anew. */
export const forgetNodeDomain = (): void => registerBuiltin('domain', nodeDomain);

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  NotImplementedError,
  nodeEventsShared,
  primordials,
  asyncContext,
  asyncLocalStorage,
  enqueueMicrotask,
  nodeError,
  sameRealmCallbacks,
  exitStateOf,
  isRiftyProcessExit,
  publicNodeProcess,
  forgetNodeDomain,
};

export function nodeDomain(): object {
  return nodeDomainOver(host)();
}
