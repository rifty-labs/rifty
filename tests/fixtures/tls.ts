import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const KEYS = '../../packages/runtime-js/tests/fixtures/node-crypto/test/fixtures/keys';

/** Node v24.16.0's own `test/fixtures/keys`: `agent1` and `agent2` by `ca1`, `agent3` by `ca2`. */
export const certificates = (...names: string[]): Record<string, string> =>
  Object.fromEntries(names.map((name) => [`${name}.pem`, read(`${KEYS}/${name}.pem`)]));

/** Two processes of a project over TLS. The output is Node 24.16.0's. */
export const tlsPrograms = {
  files: {
    'package.json': '{}\n',
    'main.mjs': read('./tls/main.mjs'),
    'server.mjs': read('./tls/server.mjs'),
    'client.mjs': read('./tls/client.mjs'),
    'refusals.mjs': read('./tls/refusals.mjs'),
    'idle.cjs': read('./tls/idle.cjs'),
    ...certificates(
      ...['agent1', 'agent2', 'agent3'].flatMap((name) => [`${name}-key`, `${name}-cert`]),
      'ca1-cert',
      'ca2-cert',
    ),
  },
  output: read('./tls/output.txt'),
  /** rifty's own: Node has the authorities, the trace and engines. */
  refusals: read('./tls/refusals.txt'),
  idle: 'function X509Certificate createPrivateKey https: TLSv1.2\nca978112 undefined\n',
};
