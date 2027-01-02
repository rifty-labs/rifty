import { readFileSync } from 'node:fs';
import { websocketServer } from '../../tools/node-parity-runner/cases/net/websocket-server.ts';
import { certificates } from './tls.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

/**
 * A loopback host in every spelling, by every way out of a program (C07). `node.txt`: Node 24.16.0's output on
 * Linux (`node main.cjs <port>`), its port the program's.
 */
export const loopbackSpellings = {
  files: {
    'main.cjs': read('./loopback-spellings/main.cjs'),
    'hosts.cjs': read('./loopback-spellings/hosts.cjs'),
    'websocket.cjs': websocketServer,
    ...certificates('agent1-key', 'agent1-cert'),
  },
  node: read('./loopback-spellings/node.txt'),
};

/** `*.localhost` is the user's machine (ADR-0676 §1): the program reaches it there, as before. */
const MACHINE = 'foo.localhost';
/**
 * Rows rifty answers otherwise, declared (`host\tpath`), for the names that are neither an address nor a name to Node:
 * `http:` by options reaches the project (backlog net/url-canonical-host-reaches-the-project); a lookup of them, Node's
 * TLS's too, is one of a name nobody here can be asked (compat `node:dns`).
 */
const DECLARED = new Set(
  ['127.0.0.1.', '127.1.', '0.0.0.0.', '"%6Cocalhost"', '"127%2E0.0.1"'].flatMap((host) =>
    ['http.get({ host })', 'http.get(upgrade)', 'tls.connect({ host })', 'https.get({ host })']
      .concat('https.get({ host }), checked', 'dns.lookup, then net.connect')
      .map((path) => `${host}\t${path}`),
  ),
);
/** Hosts with what no host has: no name here, refused by another error, and by options to `http:` as above. */
const NO_HOST = ['"127.0.0.1\\t"', '"local\\thost"', 'own@127.1'];

/** A run's rows, less the declared; what of it the machine's loopback heard, less `*.localhost`'s. */
export function spellingsAnswer(out: string, witness?: { heard: string[]; requests: string[] }) {
  const rows = out
    .split('\n')
    .filter(
      (row) =>
        row &&
        ![MACHINE, ...NO_HOST].includes(row.split('\t')[0] as string) &&
        !DECLARED.has(row.split('\t').slice(0, 2).join('\t')),
    );
  if (!witness) return { rows, outside: [], machine: true };
  const mine = (line: string) => line.includes(MACHINE);
  const outside = [...witness.heard, ...witness.requests].filter((line) => !mine(line));
  return { rows, outside, machine: witness.heard.some(mine) };
}
