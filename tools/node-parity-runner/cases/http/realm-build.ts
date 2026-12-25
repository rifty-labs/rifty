/** Builds a program whose Workers are processes, on Node's modules (`lib`) or on rifty's. */
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = fileURLToPath(new URL('.', import.meta.url));

/** The repository's own sources. */
export const REPO = fileURLToPath(new URL('../../../../', import.meta.url));

const NODE_LIB = `
  import http from 'node:http';
  import net from 'node:net';
  import stream from 'node:stream';
  export const lib = { http, net, stream, port: () => 0, afterDeath: async () => {}, held: () => false };
`;

/** A process serves its ports to the others as `dev-server-child-bootstrap.ts` does. */
const riftyLib = (repo: string): string => `
  import http from '${repo}/packages/net/src/http/index.ts';
  import { createServer } from '${repo}/packages/net/src/net.ts';
  import * as registry from '${repo}/packages/net/src/registry.ts';
  import { serveCrossRealmPreview } from '${repo}/packages/net/src/cross-realm/preview-port.ts';
  import { Writable, pipeline } from '${repo}/packages/io/src/index.ts';
  const serving = new Map();
  registry.onRegistryChange((port, action) => {
    serving.get(port)?.();
    serving.delete(port);
    if (action === 'register')
      serving.set(port, serveCrossRealmPreview(port, (r) => registry.dispatchToPort(port, r)));
  });
  export const lib = {
    http,
    net: { createServer },
    stream: { Writable, pipeline },
    // Two processes that listen on 0 may draw one port: rifty's are the realm's.
    port: (place) => 20_000 + place,
    // Node 24.16 grants a dead thread's lock only at the next lock request, of any name.
    afterDeath: () => navigator.locks.request('next', () => {}),
    held: () => registry.portsHoldLoop?.() ?? false,
  };
`;

/** `contents` imports `lib`. `repo`: whose rifty; absent: Node's own modules. */
export async function buildRealm(contents: string, outfile: string, repo?: string): Promise<void> {
  await build({
    stdin: { contents, resolveDir: here, loader: 'ts' },
    plugins: [
      {
        name: 'lib',
        setup(b) {
          b.onResolve({ filter: /^lib$/ }, () => ({ path: 'lib', namespace: 'lib' }));
          b.onLoad({ filter: /.*/, namespace: 'lib' }, () => ({
            contents: repo ? riftyLib(repo) : NODE_LIB,
            resolveDir: here,
            loader: 'ts',
          }));
        },
      },
    ],
    outfile,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    keepNames: true,
    logLevel: 'error',
    banner: {
      js: "import { createRequire as r } from 'node:module'; const require = r(import.meta.url);",
    },
  });
}
