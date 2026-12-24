/**
 * A part of the server close matrix, in a process of its own: a thread with its servers, one with
 * their clients and one with clients to kill. A Worker is a process of rifty's.
 */
import { Worker } from 'node:worker_threads';
import type { Message } from './server-close-matrix.realm.ts';
import type { Cell, Outcome } from './server-close-matrix.ts';

export interface Part {
  readonly cells: readonly Cell[];
  /** Each cell's place in the whole matrix. */
  readonly places: Record<string, number>;
  readonly node: boolean;
}

export interface PartRun {
  readonly outcomes: readonly (readonly [string, Outcome])[];
  /** Something still held the servers' process when every server had closed. */
  readonly held: boolean;
  readonly uncaught: readonly string[];
}

async function runPart(entry: string, { cells, places, node }: Part): Promise<PartRun> {
  const workers: Worker[] = [];
  try {
    const outcomes = new Map<string, Outcome>();
    const logs = new Map<string, string>();
    const start = (role: 'servers' | 'clients', own: readonly Cell[]): Worker => {
      const worker = new Worker(entry, { workerData: { role, cells: own, places } });
      workers.push(worker);
      return worker;
    };
    const servers = start('servers', cells);
    const toKill = start(
      'clients',
      cells.filter((cell) => cell.leaver === 'killed-client'),
    );
    const clients = start(
      'clients',
      cells.filter((cell) => cell.two),
    );
    const killed = new Set(cells.filter((c) => c.leaver === 'killed-client').map((c) => c.id));
    const over = await new Promise<Extract<Message, { type: 'over' }>>((resolve, reject) => {
      for (const worker of workers) {
        worker.on('error', reject);
        worker.on('message', (message: Message) => {
          if (message.type === 'refused') reject(new Error(message.error));
        });
      }
      for (const worker of [toKill, clients])
        worker.on('message', (message: Message) => {
          if (message.type === 'client') logs.set(message.id, message.log);
          else servers.postMessage(message);
        });
      servers.on('message', (message: Message) => {
        if (
          message.type === 'open' ||
          message.type === 'leave' ||
          message.type === 'read' ||
          message.type === 'drop'
        )
          (killed.has(message.id) ? toKill : clients).postMessage(message);
        if (message.type === 'kill')
          void toKill.terminate().then(() => servers.postMessage(message));
        if (message.type === 'closed') outcomes.set(message.id, message.outcome);
        if (message.type === 'over') resolve(message);
      });
    });
    const stop: Message = { type: 'stop' };
    // Node's proof that nothing holds a process whose servers closed: it ends by itself.
    const ended = (worker: Worker): Promise<boolean> =>
      new Promise((resolve) => {
        const late = setTimeout(() => resolve(false), 5_000);
        worker.once('exit', () => {
          clearTimeout(late);
          resolve(true);
        });
        worker.postMessage(stop);
      });
    const [serversEnded] = await Promise.all([ended(servers), ended(clients)]);
    for (const [id, log] of logs) {
      const outcome = outcomes.get(id);
      if (outcome) outcomes.set(id, { ...outcome, client: log });
    }
    return {
      outcomes: [...outcomes],
      held: node ? !serversEnded : over.held,
      uncaught: over.uncaught,
    };
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
}

export function servePart(): void {
  process.once('message', (part: Part) => {
    void runPart(process.argv[1] as string, part).then((run) =>
      process.send?.(run, () => process.exit()),
    );
  });
}
