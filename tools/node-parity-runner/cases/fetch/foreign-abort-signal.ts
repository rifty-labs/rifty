/**
 * The global `AbortController` replaced by another class, as Vitest's jsdom environment does (C15):
 * a Request's own signal is then of that class. Rows go outside the sandbox (real egress, as
 * `outside-redirect.test.ts`) and to a server of the project. `/hang` answers nothing, `/half` one
 * piece of its body.
 */
import { type Server, createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { npmTreeFiles } from '../../src/npm-tree-files.ts';
import type { ParityCase } from '../../src/types.ts';

/** What a request to the outside server saw of its end: `<path> closed <answer ended>`. */
export async function outsideServer(): Promise<{
  base: string;
  closed: string[];
  close: () => Promise<void>;
}> {
  const closed: string[] = [];
  const server: Server = createServer((req, res) => {
    req.on('close', () => closed.push(`${req.url} closed ${res.writableEnded}`));
    if (req.url === '/hang') return;
    if (req.url === '/half') return void res.write('first');
    req.resume().on('end', () => res.end(`ok ${req.url}`));
  });
  const address = Object.values(networkInterfaces())
    .flatMap((list) => list ?? [])
    .find((info) => info.family === 'IPv4' && !info.internal)?.address;
  if (address === undefined) throw new Error('no non-loopback IPv4 interface');
  await new Promise<void>((resolve) => server.listen(0, '0.0.0.0', resolve));
  return {
    base: `http://${address}:${(server.address() as { port: number }).port}`,
    closed,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Original `abort-controller` 3.0.0 (`fixtures/npm/abort-controller`): no `reason`, no `throwIfAborted`. */
export const ABORT_CONTROLLER = `(() => { const m = require('abort-controller'); return [m.AbortController, m.AbortSignal]; })()`;

/** jsdom 20's members: an `EventTarget` with `aborted` and `reason`, `abort(reason)`; no `throwIfAborted`. */
export const JSDOM_20_SHAPED = `(() => {
  class Signal extends EventTarget {
    #aborted = false;
    #reason;
    get aborted() { return this.#aborted; }
    get reason() { return this.#reason; }
    static fire(signal, reason) {
      if (signal.#aborted) return;
      signal.#aborted = true;
      signal.#reason = reason === undefined ? new DOMException('The operation was aborted.', 'AbortError') : reason;
      signal.dispatchEvent(new Event('abort'));
    }
  }
  class Controller {
    signal = new Signal();
    abort(reason) { Signal.fire(this.signal, reason); }
  }
  return [Controller, Signal];
})()`;

export const FOREIGN_CLASSES = [
  ['abort-controller 3.0.0', ABORT_CONTROLLER],
  ['a class with jsdom 20 members', JSDOM_20_SHAPED],
] as const;

const files = npmTreeFiles(new URL('../../fixtures/npm/abort-controller/', import.meta.url), 'v3');

/**
 * `classes`: an expression giving `[AbortController, AbortSignal]`, made global before any request.
 * `rows`: `await row(where + name, () => …)` statements, with `base`, `text`, `aborted`, `later`,
 * `Native`, `NativeSignal`, `Foreign` in scope.
 */
export const foreignSignalProgram = (
  classes: string,
  outside: string,
  rows: string,
): ParityCase => ({
  kind: 'http',
  nodeFetch: true,
  setup: { files },
  code: `
    const http = require('node:http');
    const Native = AbortController;
    const NativeSignal = AbortSignal;
    // Node loads undici at its first touch, which takes the AbortSignal then global as the one
    // RequestInit accepts. Vitest's worker has touched it before its environment's globals.
    void Request;
    const [Foreign, ForeignSignal] = ${classes};
    Object.assign(globalThis, { AbortController: Foreign, AbortSignal: ForeignSignal });
    const shown = (error) => error instanceof Error
      ? [error.name, error.message.split('\\n')[0]]
      : [String(error)];
    const row = async (name, run) => {
      try {
        console.log(name, JSON.stringify(await run()));
      } catch (error) {
        console.log(name, JSON.stringify(shown(error)));
      }
    };
    const text = async (input, init) => (await fetch(input, init)).text();
    const aborted = (Controller, ...reason) => {
      const controller = new Controller();
      controller.abort(...reason);
      return controller.signal;
    };
    const later = (Controller) => {
      const controller = new Controller();
      setTimeout(() => controller.abort(), 80);
      return controller.signal;
    };
    const closed = [];
    const local = http.createServer((req, res) => {
      req.on('close', () => closed.push(req.url + ' closed ' + res.writableEnded));
      if (req.url === '/hang') return;
      if (req.url === '/half') return void res.write('first');
      req.resume().on('end', () => res.end('ok ' + req.url));
    });
    local.listen(0, async () => {
      const at = { outside: ${JSON.stringify(outside)}, local: 'http://localhost:' + local.address().port };
      console.log('own signal foreign', new Request(at.outside).signal instanceof ForeignSignal);
      for (const [where, base] of Object.entries(at)) {
        ${rows}
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      console.log('local server saw', closed.sort().join(', '));
      local.close();
    });
  `,
});
