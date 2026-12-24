/**
 * Cross-realm `EADDRINUSE` at `listen()` (ADR-0186) — the LISTEN integration,
 * in-process. A sibling realm is simulated by a raw `BroadcastChannel` that
 * answers any `claim` for the port with `claim-deny` (exactly what a real
 * owner's answerer does). The two-real-realm hop is the browser e2e
 * (`tests/e2e/cross-realm-listen-eaddrinuse.spec.ts`).
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeOwnedPorts, createNetBuiltinOverrides } from '../builtins.ts';
import http from '../http/index.ts';
import { createServer } from '../http/server.ts';
import net from '../net.ts';
import { listPorts, unregisterPort } from '../registry.ts';
import { channelNameFor } from '../ws/channel.ts';
import { __resetPortClaims, getDefaultClaimWindowMs } from './port-claim.ts';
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

afterEach(() => {
  vi.useRealTimers();
  __resetPortClaims();
  for (const port of listPorts()) unregisterPort(port);
});

describe('listen() cross-realm EADDRINUSE (ADR-0186)', () => {
  it.each(['node:http', 'node:net'])(
    'an ended program still binding hears no other claimant and never listens, %s',
    async (id) => {
      const port = 7419;
      const owner = Symbol('program');
      const create = createNetBuiltinOverrides(owner).get(id)?.createServer as typeof createServer;
      const heard: string[] = [];
      const server = create();
      server.on('error', () => heard.push('error'));
      server.on('listening', () => heard.push('listening'));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      server.listen(port);
      closeOwnedPorts(owner);
      // A sibling's claim, with an id below any of this realm's; the witness, a channel opened
      // after the server's, gets it after the server would.
      const name = channelNameFor(previewPortChannelUrl(port));
      const [witness, sibling] = [new BroadcastChannel(name), new BroadcastChannel(name)];
      const delivered = new Promise((resolve) => witness.addEventListener('message', resolve));
      sibling.postMessage({ type: 'claim', v: PREVIEW_PORT_FRAME_VERSION, port, id: '0' });
      await delivered;
      await vi.advanceTimersByTimeAsync(getDefaultClaimWindowMs());
      witness.close();
      sibling.close();
      expect(heard).toEqual([]);
      expect(listPorts()).toEqual([]);
    },
  );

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
