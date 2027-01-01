import { asyncContext, endTakes, pageWork } from '@riftydev/io/internal';
import { AbortController } from '@riftydev/io/internal/web-classes';
// A reused realm must end outstanding node:http requests with their process.
// The host transport is aborted without delivering a later error to a dead guest.
let processEnd: AbortSignal | undefined;
/** Whose requests asked for the end: nobody's that is known among them is told (`endTakes`). */
let asked = new Set<object | null>();
export function openCommandHttp(): () => void {
  const controller = new AbortController();
  processEnd = controller.signal;
  asked = new Set();
  return () => {
    processEnd = undefined;
    for (const frame of asked) endTakes(frame);
    controller.abort();
  };
}

/** The open command's end, for Node's fetch's `node:http` transport (`fetch/network.ts`); none for the page's request. */
export function commandHttpEnd(): AbortSignal | undefined {
  if (processEnd === undefined || pageWork()) return undefined;
  asked.add(asyncContext.c);
  return processEnd;
}
