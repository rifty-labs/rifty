/**
 * V8's own call counts of functions in every Worker of a page, nested Workers included: a raw CDP
 * client on the browser's debugging port auto-attaches to each Worker paused at its start, starts
 * precise coverage (call counts), then lets it run. Nothing in the product is instrumented. A
 * Worker's counts are read while it lives: a test holds the process it counts.
 */
import { createServer } from 'node:net';

/** A free local port for `--remote-debugging-port` (chosen before the browser starts). */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

interface Message {
  readonly id?: number;
  readonly method?: string;
  readonly params?: Record<string, unknown>;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly message: string };
}

export interface Calls {
  /** Calls of each named function since the last read, summed over the Workers that answered. */
  readonly counts: Record<string, number>;
  /** Workers that answered with a script whose URL has the part asked for (a live loader). */
  readonly loaders: number;
}

export interface WorkerWatch {
  /** Calls of `names` in scripts whose URL has `urlPart`, since the last read; counters reset. */
  calls(names: readonly string[], urlPart: string): Promise<Calls>;
  /** `expression`'s awaited value in each live Worker (`undefined` where it ended); rejects where it threw. */
  evaluate(expression: string): Promise<unknown[]>;
  close(): void;
}

/** Watches the Workers the page at `pageUrlPart` starts from now on; `coverage` false: attached only. */
export async function watchWorkers(
  port: number,
  pageUrlPart: string,
  coverage = true,
): Promise<WorkerWatch> {
  const version = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as {
    webSocketDebuggerUrl: string;
  };
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });
  let next = 1;
  const pending = new Map<number, { sessionId?: string; resolve: (message: Message) => void }>();
  const workers = new Set<string>();
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Message>((resolve) => {
      const id = next++;
      pending.set(id, { ...(sessionId && { sessionId }), resolve });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }));
    });
  /** A Worker that ends before it answers detaches: its questions answer `{}`. */
  const ask = (method: string, sessionId: string, params: object = {}) =>
    workers.has(sessionId) ? send(method, params, sessionId) : Promise.resolve<Message>({});
  const autoAttach = (sessionId: string) =>
    send(
      'Target.setAutoAttach',
      { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
      sessionId,
    );
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as Message;
    if (message.id !== undefined) {
      pending.get(message.id)?.resolve(message);
      pending.delete(message.id);
      return;
    }
    if (message.method === 'Target.detachedFromTarget') {
      const sessionId = message.params?.sessionId as string;
      workers.delete(sessionId);
      for (const [id, wait] of pending)
        if (wait.sessionId === sessionId) {
          pending.delete(id);
          wait.resolve({});
        }
    }
    if (message.method !== 'Target.attachedToTarget') return;
    const sessionId = message.params?.sessionId as string;
    if ((message.params?.targetInfo as { type: string }).type !== 'worker') {
      // The page's own attach, a service worker: not counted, never held.
      if (message.params?.waitingForDebugger)
        void send('Runtime.runIfWaitingForDebugger', {}, sessionId).then(() =>
          send('Target.detachFromTarget', { sessionId }),
        );
      return;
    }
    void (async () => {
      if (coverage) {
        await send('Profiler.enable', {}, sessionId);
        await send(
          'Profiler.startPreciseCoverage',
          { callCount: true, detailed: false },
          sessionId,
        );
      }
      await autoAttach(sessionId);
      workers.add(sessionId);
      await send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    })();
  });
  const targets = (await send('Target.getTargets')).result?.targetInfos as {
    targetId: string;
    type: string;
    url: string;
  }[];
  const page = targets.find((t) => t.type === 'page' && t.url.includes(pageUrlPart));
  if (page === undefined) throw new Error(`no page target at ${pageUrlPart}`);
  const attached = await send('Target.attachToTarget', {
    targetId: page.targetId,
    flatten: true,
  });
  await autoAttach(attached.result?.sessionId as string);

  return {
    async calls(names, urlPart) {
      const counts = Object.fromEntries(names.map((n) => [n, 0]));
      let loaders = 0;
      for (const sessionId of [...workers]) {
        const reply = await ask('Profiler.takePreciseCoverage', sessionId);
        const scripts = (reply.result?.result ?? []) as {
          url: string;
          functions: { functionName: string; ranges: { count: number }[] }[];
        }[];
        let loader = false;
        for (const script of scripts) {
          if (!script.url.includes(urlPart)) continue;
          loader = true;
          for (const fn of script.functions)
            if (fn.functionName in counts)
              counts[fn.functionName] = (counts[fn.functionName] ?? 0) + (fn.ranges[0]?.count ?? 0);
        }
        if (loader) loaders++;
      }
      return { counts, loaders };
    },
    async evaluate(expression) {
      const out: unknown[] = [];
      for (const sessionId of [...workers]) {
        const params = { expression, awaitPromise: true, returnByValue: true };
        const reply = await ask('Runtime.evaluate', sessionId, params);
        const result = reply.result as
          | {
              result?: { value?: unknown };
              exceptionDetails?: { text: string; exception?: { description?: string } };
            }
          | undefined;
        const threw = result?.exceptionDetails;
        if (threw) throw new Error(`in a Worker: ${threw.exception?.description ?? threw.text}`);
        out.push(result?.result?.value);
      }
      return out;
    },
    close: () => ws.close(),
  };
}
