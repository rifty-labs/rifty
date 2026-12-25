import { dispatchToPort, listPorts, onRegistryChange, serveCrossRealmPreview } from '@riftydev/net';
import { watchServedPorts } from './port-watch.ts';

/** The preview of every port a program of the owner opens. Once a realm. */
export function serveProgramPorts(): void {
  watchServedPorts({
    listPorts,
    subscribe: onRegistryChange,
    servePreview: (port) =>
      serveCrossRealmPreview(port, (request) => dispatchToPort(port, request)),
    post: () => {},
  });
}
