/**
 * A port nothing listens on, for cells that expect a refused connect (#919).
 * A port listened on and closed is free for the next `listen(0)` beside it,
 * which then answers the cells (Node `EPROTO` to an https request). This one
 * lies below the kernel's ephemeral range, where no `listen(0)` looks; above
 * Fetch's bad ports (highest 10080: the host fetch rifty egresses through
 * fails those by name, not refused); below `cli-report.spec.ts`'s 20000-31999.
 * Nothing holds it, so the `localPort` cells still bind it. Chosen by what the
 * cells do, a connect to it and a connect from it, never a listen: that would
 * answer a file whose dead port it is.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { type AddressInfo, type NetConnectOpts, connect, createServer } from 'node:net';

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

/** `connected` or the error's code. */
function attempt(options: NetConnectOpts): Promise<string> {
  return new Promise((resolve) => {
    const socket = connect(options);
    socket.once('error', (e: NodeJS.ErrnoException) => resolve(e.code ?? e.message));
    socket.once('connect', () => {
      socket.destroy();
      resolve('connected');
    });
  });
}

/** `hosts`: the addresses besides loopback that the cells connect to the port on. */
export async function deadPort(...hosts: string[]): Promise<number> {
  const low = ephemeralLow();
  if (low < LOW + SPAN)
    throw new Error(`ephemeral range starts at ${low}, inside ${LOW}-${LOW + SPAN - 1}`);
  // A loopback server for the bind probe: `localPort` binds `0.0.0.0`, as the cells do.
  const target = createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  const to = (target.address() as AddressInfo).port;
  let last: string[] = [];
  try {
    for (let step = 0; step < 100; step++) {
      const port = LOW + Math.floor(Math.random() * SPAN);
      const into = await Promise.all(
        ['127.0.0.1', ...hosts].map((host) => attempt({ host, port })),
      );
      const from = into.every((code) => code === 'ECONNREFUSED')
        ? await attempt({ host: '127.0.0.1', port: to, localPort: port })
        : 'not tried';
      if (from === 'connected') return port;
      last = [...into, `bind ${from}`];
    }
  } finally {
    await new Promise<void>((resolve) => target.close(() => resolve()));
  }
  throw new Error(`no dead port in ${LOW}-${LOW + SPAN - 1}; last probe: ${last.join(', ')}`);
}
