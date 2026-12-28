import { type BuiltinGroup, registerWebStreams } from '@riftydev/io';
import { installWebStreams } from '../../internal/web-stream-transfer.ts';
import streamWebModule from '../stream-web.ts';

/**
 * `node:stream/web` and the web stream globals: Node's (ADR-0613), installed over the host's before
 * Node's fetch, with their transfer between realms. Without it a realm carries none of it; its
 * absence (`webStreamsAbsent`) names the 'web-streams' capability.
 */
export const webStreamsBuiltins: BuiltinGroup = {
  capability: 'web-streams',
  builtins: { 'stream/web': () => streamWebModule },
  install() {
    registerWebStreams({ install: () => installWebStreams(streamWebModule) });
  },
};
