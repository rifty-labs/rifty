/** `require('domain')`: `domain.ts` and Node's `lib/domain.js`, one file its first load reads (ADR-0640, ADR-0672). */
import { EventEmitter, nodeEventsShared, primordials } from '@riftydev/io';
import { asyncContext, asyncLocalStorage } from '@riftydev/io/internal';
import { nodeError } from '../../internal/node-validators.ts';
import { exitStateOf, isRiftyProcessExit } from '../process-lifecycle-events.ts';
import { publicNodeProcess } from '../process-public.ts';
import { nodeDomainOver } from './from-file.ts';

/** What the file takes from the bundle: `HOST` of the generator names each one's module. */
const host = {
  EventEmitter,
  nodeEventsShared,
  primordials,
  asyncContext,
  asyncLocalStorage,
  nodeError,
  exitStateOf,
  isRiftyProcessExit,
  publicNodeProcess,
};

export const nodeDomain = (): object => nodeDomainOver(host)();
