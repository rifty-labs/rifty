import { AbortController } from '@riftydev/io/internal/web-classes';
// A reused realm must end outstanding node:http requests with their process.
// The host transport is aborted without delivering a later error to a dead guest.
let processEnd: AbortSignal | undefined;
export function openCommandHttp(): () => void {
  const controller = new AbortController();
  processEnd = controller.signal;
  return () => {
    processEnd = undefined;
    controller.abort();
  };
}

/** The open command's end, for Node's fetch's `node:http` transport (`fetch/network.ts`). */
export function commandHttpEnd(): AbortSignal | undefined {
  return processEnd;
}
