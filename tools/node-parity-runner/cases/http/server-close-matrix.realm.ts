/**
 * One process of the server close matrix: a Worker with the servers, or with clients of servers in
 * another one. The same program on Node's modules and on rifty's ({@link Lib}).
 */
import type * as NodeHttp from 'node:http';
import type * as NodeNet from 'node:net';
import type * as NodeStream from 'node:stream';
import { parentPort, workerData } from 'node:worker_threads';
import { type Cell, HANGS_MS, type Outcome, isBig } from './server-close-matrix.ts';

export interface Lib {
  readonly http: Pick<typeof NodeHttp, 'createServer' | 'request' | 'Agent'>;
  readonly net: Pick<typeof NodeNet, 'createServer'>;
  readonly stream: Pick<typeof NodeStream, 'pipeline' | 'Writable'>;
  /** The port a cell's server asks for, by the cell's place in the matrix. */
  readonly port: (place: number) => number;
  /** Settles once this process can know of a death. */
  readonly afterDeath: () => Promise<unknown>;
  /** Whether an open connection or a reply holds this process. Node: its Worker ends by itself. */
  readonly held: () => boolean;
}

export type Message =
  /** Server → client: the cell's port; it may leave; `close()` finished, say what it got; the cell is over. */
  | { readonly type: 'open'; readonly id: string; readonly port: number }
  | { readonly type: 'leave'; readonly id: string }
  | { readonly type: 'read'; readonly id: string }
  | { readonly type: 'drop'; readonly id: string }
  /** Client → server: it has all it will get; it has left; it has said. */
  | { readonly type: 'got'; readonly id: string }
  | { readonly type: 'left'; readonly id: string }
  | { readonly type: 'said'; readonly id: string }
  /** Server → test: the clients of killed cells may be killed; the outcomes. */
  | { readonly type: 'kill' }
  | { readonly type: 'closed'; readonly id: string; readonly outcome: Outcome }
  | { readonly type: 'client'; readonly id: string; readonly log: string }
  | { readonly type: 'over'; readonly held: boolean; readonly uncaught: readonly string[] }
  | { readonly type: 'stop' };

/** Cells between their first byte and their `close()` at a time. */
const ACTIVE = 96;
/** Of 1 MiB each. More keep a process busy for longer than a client looks for its server (500 ms). */
const ACTIVE_BIG = 12;
/** A stage that does not come (a refusal, a lost answer) ends its wait. */
const STAGE_MS = 1_500;
/**
 * A client looks for a server of another process for 500 ms (`CROSS_REALM_PROBE_MS`): on a busy
 * machine a process with a hundred cells is late, and the cell never began.
 */
const REFUSALS = 2;
/** Between two chunks of a slow reader. */
const SLOW_MS = 15;
const PART = new Uint8Array(65_536);
const PARTS = 16;
/** What is under way when a stage has come. */
const SETTLE_MS = 40;

async function sendParts(res: NodeHttp.ServerResponse): Promise<void> {
  for (let i = 0; i < PARTS; i++)
    if (!res.write(PART)) await new Promise<void>((resolve) => res.once('drain', resolve));
  res.end();
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function gate(): { readonly open: () => void; readonly passed: Promise<void> } {
  let open = (): void => {};
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, passed };
}

const inTime = (stage: Promise<void>): Promise<void> => Promise.race([stage, wait(STAGE_MS)]);

/** `close()` may finish before its client has read all. */
const reading = (cell: Cell): boolean =>
  isBig(cell) && cell.client !== 'never' && cell.leaver === 'nobody';

interface Client {
  readonly got: Promise<void>;
  /** The answer ended or broke. */
  readonly done: Promise<void>;
  readonly leave: () => void;
  readonly log: () => string;
  readonly drop: () => void;
}

function startClient({ http }: Lib, cell: Cell, port: number, again?: () => void): Client {
  const log: string[] = [];
  let left = false;
  const note = (event: string): void => {
    if (!left) log.push(event);
  };
  const got = gate();
  const done = gate();
  let bytes = 0;
  const agent = new http.Agent({ keepAlive: cell.keepAlive });
  const method =
    cell.upload !== 'no-body' ? 'POST' : cell.answer.startsWith('HEAD') ? 'HEAD' : 'GET';
  const req = http.request({ host: '127.0.0.1', port, method, agent }, (res) => {
    note(String(res.statusCode));
    if (cell.answer === 'head-open' || cell.client === 'never') got.open();
    res.on('error', (err) => {
      note((err as { code?: string }).code ?? err.message);
      done.open();
    });
    if (cell.client === 'never') return;
    res.on('data', (chunk: Uint8Array) => {
      note('data');
      bytes += chunk.byteLength;
      if (cell.answer === 'part-open' || cell.client === 'slowly') got.open();
      if (cell.client !== 'slowly') return;
      res.pause();
      setTimeout(() => res.resume(), SLOW_MS);
    });
    res.on('end', () => {
      note(`end ${bytes}`);
      got.open();
      done.open();
    });
  });
  req.on('error', (err) => {
    if (again && !left && (err as { code?: string }).code === 'ECONNREFUSED') return again();
    note((err as { code?: string }).code ?? err.message);
    got.open();
    done.open();
  });
  void (async () => {
    const [count, size] = cell.upload === 'large' ? [6, 61_440] : [3, 1_500];
    if (cell.upload !== 'no-body')
      for (let i = 0; i < count && !req.destroyed; i++) {
        req.write(Buffer.alloc(size));
        await wait(1);
      }
    if (cell.upload !== 'half') req.end();
  })();
  if (cell.answer === 'none') void wait(SETTLE_MS).then(got.open);
  return {
    got: got.passed,
    done: done.passed,
    leave: () => {
      left = true;
      if (cell.leaver === 'agent') agent.destroy();
      else req.destroy();
    },
    // One chunk or two is the transport's matter.
    log: () => log.filter((event, i) => event !== 'data' || log[i - 1] !== 'data').join(' '),
    drop: () => {
      req.destroy();
      agent.destroy();
    },
  };
}

type Raw = NodeNet.Socket;

interface Served {
  readonly acted: Promise<void>;
  readonly socketLeaves: () => void;
  readonly disturbed: () => boolean;
  readonly server: NodeNet.Server & { closeAllConnections?(): void };
}

const RAW_204 = 'HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n';
const RAW_CHUNKED =
  'HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n5\r\nwhole\r\n0\r\n';
const RAW_SPLIT =
  'HTTP/1.1 200 OK\r\nContent-Length: 13\r\nConnection: close\r\n\r\nab\r\n0\r\n\r\n';
const RAW_HEAD = 'HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\n';

function startServer(lib: Lib, cell: Cell, close: () => void, refuse: (e: Error) => void): Served {
  const acted = gate();
  // More than one when a client that gave up looking for a busy server asked again.
  const sockets: (Raw | null)[] = [];
  let failed = false;
  const hear = (emitter: NodeJS.EventEmitter): void => {
    emitter.on('error', ({ code }: { code?: string }) => {
      // A client that leaves in its upload is the cell's own end of it.
      if (code?.startsWith('HPE_') && code !== 'HPE_INVALID_EOF_STATE') failed = true;
    });
    if (cell.throws)
      emitter.on('close', () => {
        throw new Error('thrown by the program');
      });
  };
  const act = (answer: () => void): void => {
    if (cell.closeFirst) close();
    try {
      answer();
    } catch (err) {
      refuse(err as Error);
    }
    acted.open();
  };

  const onConnection = (raw: Raw): void => {
    sockets.push(raw);
    hear(raw);
    const answer = (): void => act(reply);
    if (cell.moment === 'at-data') raw.once('data', answer);
    if (cell.reader === 'reads') raw.resume();
    const reply = (): void => {
      if (cell.answer === 'part-open') raw.write(`${RAW_HEAD}pa`);
      if (cell.answer === 'length-open') raw.write(`${RAW_HEAD}whole`);
      if (cell.answer === 'chunked-open') {
        raw.write(RAW_CHUNKED);
        setTimeout(() => raw.write('\r\n'), 20);
      }
      if (cell.answer === 'length-split') {
        raw.write(RAW_SPLIT);
        setTimeout(() => raw.end('tail'), 20);
      }
      if (cell.answer === '204-open') raw.write(RAW_204);
      if (cell.answer === 'whole') raw.end(`${RAW_HEAD}whole`);
      if (cell.answer === 'end') raw.end();
      if (cell.answer === 'destroy') raw.destroy();
    };
    if (cell.moment === 'at-request') answer();
  };

  const onRequest = (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse): void => {
    sockets.push(req.socket);
    for (const emitter of [req.socket, req, res]) if (emitter) hear(emitter);
    const answer = (): void =>
      act(() => {
        const status = Number.parseInt(cell.answer, 10);
        if (status) res.writeHead(status);
        if (cell.answer.startsWith('length'))
          res.setHeader('Content-Length', cell.answer === 'length-open' ? 5 : 0);
        if (cell.answer === 'length-open') res.write('whole');
        else if (cell.answer === 'big') res.end(new Uint8Array(PART.length * PARTS));
        else if (cell.answer === 'big-parts') void sendParts(res);
        else if (cell.answer === 'part-open' || cell.answer === 'part+destroy') res.write('part');
        else if (cell.answer.endsWith('-open')) res.flushHeaders();
        else if (cell.answer !== 'none' && cell.answer !== 'destroy')
          res.end(status || cell.answer === 'HEAD' ? undefined : 'whole');
        if (cell.answer === 'destroy') res.destroy();
        if (cell.answer === 'part+destroy') setTimeout(() => res.destroy(), 10);
        if (cell.answer === 'whole+req.destroy') setTimeout(() => req.destroy(), 10);
      });
    if (cell.moment === 'at-request') answer();
    const atData = (): void => {
      if (cell.moment === 'at-data') answer();
    };
    if (cell.reader === 'pauses')
      req.once('data', () => {
        req.pause();
        atData();
      });
    if (cell.reader === 'reads') {
      req.once('data', atData);
      req.resume();
      if (cell.moment === 'at-end') req.on('end', answer);
    }
    if (cell.reader === 'pipeline') {
      const full = new lib.stream.Writable({ write: (_c, _e, cb) => cb(new Error('full')) });
      lib.stream.pipeline(req, full, atData);
    }
  };

  return {
    acted: acted.passed,
    // An answer that ended is compared all the same.
    disturbed: () => sockets.length === 0 || (failed && /none|-open$/.test(cell.answer)),
    socketLeaves: () => {
      for (const socket of sockets) socket?.destroy();
    },
    server:
      cell.server === 'net' ? lib.net.createServer(onConnection) : lib.http.createServer(onRequest),
  };
}

const post = (message: Message): void => parentPort?.postMessage(message);

function runServers(lib: Lib, cells: readonly Cell[], places: Record<string, number>): void {
  const heard = new Map<string, Record<'got' | 'left' | 'said', ReturnType<typeof gate>>>();
  const killed = gate();
  const uncaught = new Set<string>();
  process.on('uncaughtException', (err) => {
    if (err.message !== 'thrown by the program') uncaught.add(String(err));
  });
  let toKill = cells.filter((cell) => cell.leaver === 'killed-client').length;

  /** Ends what a cell left, once the process's hold was read. */
  const drops: (() => void)[] = [];

  const run = async (cell: Cell): Promise<() => Promise<void>> => {
    let refused: string | undefined;
    let closedIn: number | null = null;
    let askedAt = 0;
    const closed = gate();
    const close = (): void => {
      if (askedAt) return;
      askedAt = performance.now();
      served.server.close(() => {
        closedIn = Math.round(performance.now() - askedAt);
        closed.open();
      });
    };
    const refuse = (err: Error): void => {
      refused ??= err.message;
    };
    const served = startServer(lib, cell, close, refuse);
    await new Promise<void>((resolve) =>
      served.server.listen(lib.port(places[cell.id] ?? 0), '127.0.0.1', resolve),
    );
    const { port } = served.server.address() as NodeNet.AddressInfo;
    let client: Client | undefined;
    const remote = { got: gate(), left: gate(), said: gate() };
    if (cell.two) {
      heard.set(cell.id, remote);
      post({ type: 'open', id: cell.id, port });
    } else client = startClient(lib, cell, port);

    await inTime(served.acted);
    await inTime(client?.got ?? remote.got.passed);
    await wait(SETTLE_MS);
    if (cell.leaver === 'server')
      try {
        served.socketLeaves();
      } catch (err) {
        refuse(err as Error);
      }
    else if (cell.leaver === 'killed-client') {
      if (--toKill === 0) post({ type: 'kill' });
      await killed.passed;
    } else if (cell.leaver !== 'nobody') {
      if (client) client.leave();
      else {
        post({ type: 'leave', id: cell.id });
        await inTime(remote.left.passed);
      }
    }
    await wait(SETTLE_MS);
    close();
    return async () => {
      await Promise.race([closed.passed, wait(askedAt + HANGS_MS - performance.now())]);
      if (client && reading(cell)) await inTime(client.done);
      post({
        type: 'closed',
        id: cell.id,
        outcome: {
          closed: closedIn,
          client: client?.log() ?? '',
          disturbed: served.disturbed(),
          ...(refused && { refused }),
        },
      });
      if (cell.two && cell.leaver !== 'killed-client') {
        post({ type: 'read', id: cell.id });
        await inTime(remote.said.passed);
        if (reading(cell)) await inTime(remote.said.passed);
      }
      const end = (): void => {
        served.server.closeAllConnections?.();
        try {
          served.socketLeaves();
        } catch {}
      };
      // An open connection holds its process: what still holds it after these is of closed servers.
      if (closedIn === null) end();
      drops.push(() => {
        end();
        client?.drop();
        if (cell.two) post({ type: 'drop', id: cell.id });
      });
    };
  };

  parentPort?.on('message', (message: Message) => {
    if (message.type === 'got' || message.type === 'left' || message.type === 'said')
      heard.get(message.id)?.[message.type].open();
    if (message.type === 'kill') void lib.afterDeath().then(killed.open);
    if (message.type === 'stop') parentPort?.close();
  });

  void (async () => {
    const results: Promise<void>[] = [];
    // Killed together: they wait for each other and take no place.
    const queue = cells.filter((cell) => cell.leaver !== 'killed-client');
    const together = cells.filter((cell) => cell.leaver === 'killed-client');
    const worker = async (): Promise<void> => {
      for (let cell = queue.shift(); cell; cell = queue.shift()) results.push((await run(cell))());
    };
    await Promise.all([
      ...Array.from({ length: cells.some(isBig) ? ACTIVE_BIG : ACTIVE }, worker),
      ...together.map(async (cell) => void results.push((await run(cell))())),
    ]);
    await Promise.all(results);
    await lib.afterDeath(); // of a client killed while its request was on the way
    await wait(500);
    const held = lib.held();
    for (const drop of drops) drop();
    await wait(500);
    post({ type: 'over', held, uncaught: [...uncaught] });
  })();
}

function runClients(lib: Lib, cells: ReadonlyMap<string, Cell>): void {
  const clients = new Map<string, Client>();
  process.on('uncaughtException', () => {});
  parentPort?.on('message', (message: Message) => {
    if (message.type === 'open') {
      const { id, port } = message;
      const start = (retries: number): void => {
        const again = retries ? (): void => start(retries - 1) : undefined;
        const client = startClient(lib, cells.get(id) as Cell, port, again);
        clients.set(id, client);
        void client.got.then(() => {
          post({ type: 'client', id, log: client.log() });
          post({ type: 'got', id });
        });
      };
      start(REFUSALS);
    }
    if (message.type === 'leave') {
      clients.get(message.id)?.leave();
      post({ type: 'left', id: message.id });
    }
    if (message.type === 'drop') clients.get(message.id)?.drop();
    if (message.type === 'read') {
      const client = clients.get(message.id);
      const say = (): void => {
        post({ type: 'client', id: message.id, log: client?.log() ?? '' });
        post({ type: 'said', id: message.id });
      };
      if (client && reading(cells.get(message.id) as Cell)) void inTime(client.done).then(say);
      else say();
    }
    if (message.type === 'stop') parentPort?.close();
  });
}

export function runRealm(lib: Lib): void {
  const { role, cells, places } = workerData as {
    role: 'servers' | 'clients';
    cells: readonly Cell[];
    places: Record<string, number>;
  };
  if (role === 'servers') runServers(lib, cells, places);
  else runClients(lib, new Map(cells.map((cell) => [cell.id, cell])));
}
