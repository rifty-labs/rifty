/**
 * `@riftydev/io/internal/web-streams`: Node's web streams over the root core (ADR-0613), for the
 * 'web-streams' group only: no entry a program's other code loads holds them (ADR-0621).
 */
import { captureHostStreams, captureNodeReadable } from '../host-fetch.ts';
import { primordials } from '../primordials/node-primordials.ts';
import { bindWebStreams, isDisturbed, preserveName } from './host.ts';
import { type WebStreamTransfer, createWebStreams } from './node/web.ts';

export function browserWebStreams(transfer: WebStreamTransfer) {
  // The host's classes first, as rifty's own I/O reads them (once: `installFetchGlobals` took them
  // already in a program realm).
  captureHostStreams();
  const web = bindWebStreams((core, process) => createWebStreams(core, process, transfer));
  captureNodeReadable(web('internal/webstreams/readablestream'), isDisturbed);
  const classes = web('stream/web');
  for (const name of primordials.ObjectKeys(classes)) {
    const ctor = classes[name] as { prototype: object };
    preserveName(ctor, name);
    // Node snapshots the class name into the tag during module evaluation.
    if (primordials.ObjectGetOwnPropertyDescriptor(ctor.prototype, Symbol.toStringTag))
      primordials.ObjectDefineProperty(ctor.prototype, Symbol.toStringTag, { value: name });
  }
  return web;
}
