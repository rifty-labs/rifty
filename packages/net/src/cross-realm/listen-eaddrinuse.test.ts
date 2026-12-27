/**
 * Cross-realm `EADDRINUSE` at `listen()` (ADR-0186) — the LISTEN integration,
 * in-process. A sibling realm is simulated by a raw `BroadcastChannel` that
 * answers any `claim` for the port with `claim-deny` (exactly what a real
 * owner's answerer does). The two-real-realm hop is the browser e2e
 * (`tests/e2e/cross-realm-listen-eaddrinuse.spec.ts`).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { openProgramNet } from '../builtins.ts';
import http from '../http/index.ts';
import { createServer } from '../http/server.ts';
import net from '../net.ts';
import { allocateEphemeralPort, listPorts, unregisterPort } from '../registry.ts';
import { channelNameFor } from '../ws/channel.ts';
import * as portClaims from './port-claim.ts';
import { __resetPortClaims } from './port-claim.ts';
import { PREVIEW_PORT_FRAME_VERSION, previewPortChannelUrl } from './preview-port.ts';

/** A raw deny-answerer standing in for a sibling realm that already owns `port`. */
function siblingOwner(port: number): BroadcastChannel {
  const channel = new BroadcastChannel(channelNameFor(previewPortChannelUrl(port)));
  channel.addEventListener('message', (event) => {
    const frame = (event as MessageEvent).data as { type?: string; port?: number; id?: string };
    if (frame.type === 'claim' && frame.port === port) {
      channel.postMessage({
        type: 'claim-deny',
        v: PREVIEW_PORT_FRAME_VERSION,
        port,
        id: frame.id,
      });
    }
  });
  return channel;
}

const claimWindowMs = portClaims.getDefaultClaimWindowMs();

afterEach(() => {
  vi.useRealTimers();
  portClaims.setDefaultClaimWindowMs(claimWindowMs);
  __resetPortClaims();
  for (const port of listPorts()) unregisterPort(port);
});

describe('listen() cross-realm EADDRINUSE (ADR-0186)', () => {
  it('emits a Node-shaped EADDRINUSE and does not keep the port when a sibling realm owns it', async () => {
    const port = 7411;
    const sibling = siblingOwner(port);
    const s = createServer();
    let listened = false;
    s.on('listening', () => {
      listened = true;
    });

    const err = await new Promise<Error & Record<string, unknown>>((resolve) => {
      s.on('error', (...args: unknown[]) => resolve(args[0] as Error & Record<string, unknown>));
      s.listen({ port });
    });

    expect(err.code).toBe('EADDRINUSE');
    expect(err.errno).toBe(-98);
    expect(err.syscall).toBe('listen');
    expect(err.port).toBe(port);
    expect(listened).toBe(false); // never fired 'listening' for the failed bind
    expect(s.address()).toBeNull(); // unregistered on loss
    sibling.close();
  });

  it("an ended program's bind is gone, unheard, and the next takes the port at once", async () => {
    const port = 7423;
    const heard: string[] = [];
    const program = openProgramNet();
    const dead = createServer();
    for (const name of ['listening', 'error', 'close']) dead.on(name, () => heard.push(name));
    dead.listen(port);
    // Its second `listen` of the port waits for the first one's outcome.
    createServer()
      .on('error', () => heard.push('second'))
      .listen(port);
    expect(program.holdLoop()).toBe(true);
    expect(program.end()).toBe(false);

    const next = createServer();
    await new Promise<void>((resolve, reject) => {
      next.on('error', reject);
      next.listen(port, () => resolve());
    });
    expect(heard).toEqual([]);
    next.close();
  });

  it('a request waiting for a bind its program ended in is one left open', async () => {
    const port = 7424;
    const program = openProgramNet();
    // Keep the bind pending past the test timeout. Only the request may mark it asked.
    portClaims.setDefaultClaimWindowMs(60_000);
    createServer().listen(port);
    const claimWon = vi.spyOn(portClaims, 'claimWon');
    const asking = http.get(`http://127.0.0.1:${port}`).on('error', () => {});
    const closed = new Promise<void>((resolve) => asking.once('close', () => resolve()));
    try {
      // 'finish' runs on connect, before dispatch asks for the bind's outcome.
      await vi.waitFor(() => expect(claimWon).toHaveBeenCalledWith(port), 5_000);
      expect(portClaims.isPortClaimed(port)).toBe(true);
      expect(program.end()).toBe(true);
    } finally {
      claimWon.mockRestore();
      if (portClaims.isPortClaimed(port)) program.end();
      asking.destroy();
      await closed;
    }
  });

  it('a request made in the turn of listen() reaches the server, as in Node', async () => {
    const s = createServer((_req, res) => res.end('served')).listen(7419);
    const body = await new Promise<string>((resolve, reject) => {
      http
        .get('http://localhost:7419', (res) => {
          res.on('data', (chunk) => resolve(String(chunk)));
        })
        .on('error', reject);
    });
    expect(body).toBe('served');
    s.close();
  });

  it('does not register or serve an http port while the cross-realm claim is pending', async () => {
    const port = 7413;
    const sibling = siblingOwner(port);
    const s = createServer((_req, res) => res.end('must-not-serve'));

    const error = new Promise<Error & Record<string, unknown>>((resolve) => {
      s.on('error', (err) => resolve(err as Error & Record<string, unknown>));
    });
    s.listen({ port });

    expect(listPorts()).not.toContain(port);
    const err = await error;
    expect(err.code).toBe('EADDRINUSE');
    expect(listPorts()).not.toContain(port);
    sibling.close();
  });

  it('does not register or serve a net port while the cross-realm claim is pending', async () => {
    const port = 7414;
    const sibling = siblingOwner(port);
    const s = net.createServer();

    const error = new Promise<Error & Record<string, unknown>>((resolve) => {
      s.on('error', (err) => resolve(err as Error & Record<string, unknown>));
    });
    s.listen({ port });

    expect(listPorts()).not.toContain(port);
    const err = await error;
    expect(err.code).toBe('EADDRINUSE');
    expect(listPorts()).not.toContain(port);
    sibling.close();
  });

  it('listen(0) in the turn of a listen(port) still claiming that port takes another, as in Node', async () => {
    const port = allocateEphemeralPort(); // the one listen(0) would take next
    const listen = (s: ReturnType<typeof createServer>, on: number) =>
      new Promise<number>((resolve, reject) => {
        s.on('error', reject);
        s.listen(on, () => resolve((s.address() as { port: number }).port));
      });
    const [fixed, any] = [createServer(), createServer()];
    const [bound, other] = await Promise.all([listen(fixed, port), listen(any, 0)]);
    expect([bound, other === port]).toEqual([port, false]);
    fixed.close();
    any.close();
  });

  it('binds + fires listening on a free port (no sibling owner)', async () => {
    const port = 7412;
    const s = createServer();
    let errored: unknown = null;
    s.on('error', (...args: unknown[]) => {
      errored = args[0];
    });
    await new Promise<void>((resolve) => s.listen({ port }, () => resolve()));
    expect(errored).toBeNull();
    expect(s.address()).toEqual({
      address: '127.0.0.1',
      family: 'IPv4',
      port,
    });
    s.close();
  });
});
