/**
 * A port nothing listens on, for cells that expect a refused connect (#919).
 * A port listened on and closed is free for the next `listen(0)` beside it,
 * which then answers the cells (Node `EPROTO` to an https request). This one
 * lies below the kernel's ephemeral range, where no `listen(0)` looks; above
 * Fetch's bad ports (highest 10080: the host fetch rifty egresses through
 * fails those by name, not refused); below `cli-report.spec.ts`'s 20000-31999.
 * Nothing holds it: a client may still bind it as its `localPort`. Chosen by
 * connect probes, never a listen: that would answer a file whose dead port it is.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { connect } from 'node:net';

const LOW = 11_000;
const SPAN = 9_000;

/** The lowest port the kernel hands out to `listen(0)`. */
export function ephemeralLow(): number {
  const range =
    process.platform === 'darwin'
      ? execFileSync('sysctl', ['-n', 'net.inet.ip.portrange.first'], { encoding: 'utf8' })
      : readFileSync('/proc/sys/net/ipv4/ip_local_port_range', 'utf8');
  return Number(range.trim().split(/\s+/)[0]);
}

function refused(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, host);
    socket.once('error', (e: NodeJS.ErrnoException) => resolve(e.code === 'ECONNREFUSED'));
    socket.once('connect', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/** `hosts`: the addresses besides loopback that the cells connect to the port on. */
export async function deadPort(...hosts: string[]): Promise<number> {
  const low = ephemeralLow();
  if (low < LOW + SPAN)
    throw new Error(`ephemeral range starts at ${low}, inside ${LOW}-${LOW + SPAN - 1}`);
  for (let step = 0; step < 100; step++) {
    const port = LOW + Math.floor(Math.random() * SPAN);
    const answers = await Promise.all(['127.0.0.1', ...hosts].map((h) => refused(h, port)));
    if (answers.every(Boolean)) return port;
  }
  throw new Error(`no refused port in ${LOW}-${LOW + SPAN - 1}`);
}
