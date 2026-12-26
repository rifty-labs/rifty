import { NODE_NETWORK_FETCH, type NodeNetworkFetch } from '../../../packages/io/src/host-fetch.ts';
import { realmRecord } from '../../../packages/io/src/realm-record.ts';
import { createNodeNetworkTransport } from '../../../packages/runtime-js/src/builtins/fetch/install.ts';

/**
 * Mirror the worker's `node:http` egress (`installFetchKeepalive` → `NODE_NETWORK_FETCH`) for one
 * case: its exchange holds the loop as a Node socket handle does; the bare host `fetch` holds nothing.
 * Built at the case's first exchange: building Fetch loads builtins a case without one must not see.
 */
export function installCaseNetworkTransport(): () => void {
  if (Object.hasOwn(realmRecord, NODE_NETWORK_FETCH)) return () => {};
  const hostFetch = globalThis.fetch.bind(globalThis);
  let transport: NodeNetworkFetch | undefined;
  const value: NodeNetworkFetch = (url, init) => {
    transport ??= createNodeNetworkTransport(hostFetch);
    return transport(url, init);
  };
  Object.defineProperty(realmRecord, NODE_NETWORK_FETCH, { configurable: true, value });
  return () => Reflect.deleteProperty(realmRecord, NODE_NETWORK_FETCH);
}

/** rifty's `fetch` globals, as a Workbench process has them. */
export async function installCaseFetch(): Promise<void> {
  const { installNodeFetch } = await import(
    '../../../packages/runtime-js/src/builtins/fetch/install.ts'
  );
  installNodeFetch();
}
