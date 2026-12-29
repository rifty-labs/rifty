import { spawn } from 'node:child_process';
import { dirname } from 'node:path';

const ATTEMPTS = 5;

/**
 * Runs `file`, a server of a fixture, under real Node on ports of this machine, given as its arguments.
 * Resolves once it has said `ready` for each. Not port 0: such a server may start again on its port, or
 * write it into a page before it listens. Below 32768, where no outgoing connection lands (`traps.md`,
 * host-oracle-ephemeral-port); one taken all the same: other ports. A server that ends or finds none:
 * an error with its words.
 */
export async function serveByNode(
  file: string,
  { ready = 'up', count = 1 } = {},
): Promise<{ ports: number[]; stop(): void }> {
  let said = '';
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const first = 20_000 + Math.floor(Math.random() * 12_000);
    const ports = Array.from({ length: count }, (_, i) => first + i);
    // A process group: a server may run in a child of its own.
    const server = spawn(process.execPath, [file, ...ports.map(String)], {
      cwd: dirname(file),
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stop = () => {
      try {
        process.kill(-(server.pid as number), 'SIGKILL');
      } catch {
        // It has ended.
      }
    };
    said = '';
    const state = await new Promise<'up' | 'taken' | 'ended'>((resolve) => {
      let out = '';
      server.stdout.on('data', (chunk) => {
        out += chunk;
        if (out.split(ready).length > count) resolve('up');
      });
      server.stderr.on('data', (chunk) => {
        said += chunk;
        process.stderr.write(chunk);
        if (said.includes('EADDRINUSE')) resolve('taken');
      });
      server.once('close', () => resolve('ended'));
    });
    if (state === 'up') return { ports, stop };
    stop();
    if (state === 'ended') throw new Error(`${file} ended before it listened:\n${said}`);
  }
  throw new Error(`${file} found no free port in ${ATTEMPTS} attempts:\n${said}`);
}
