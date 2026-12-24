import { dispatchToPort, listPorts, onRegistryChange, serveCrossRealmPreview } from '@riftydev/net';
import { watchServedPorts } from './port-watch.ts';

/** Every port a program of this realm opens answers the page and the other processes. Once a realm. */
export function serveProgramPorts(): void {
  watchServedPorts({
    listPorts,
    subscribe: onRegistryChange,
    servePreview: (port) =>
      serveCrossRealmPreview(port, (request) => dispatchToPort(port, request)),
    post: () => {},
  });
}
