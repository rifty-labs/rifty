import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { connect } from './no-coi-build-browser.mjs';

let server: WebSocketServer | undefined;
afterEach(() => server?.close());

describe('CDP socket', () => {
  it('fails what waits, and what is sent after, when the browser end closes', async () => {
    server = new WebSocketServer({ port: 0 });
    await new Promise((resolve) => server?.once('listening', resolve));
    // A browser that dies with a command unanswered.
    server.on('connection', (socket) => socket.once('message', () => socket.terminate()));
    const { port } = server.address() as AddressInfo;
    const cdp = await connect(`ws://127.0.0.1:${port}`, () => {});
    await expect(cdp.send('Target.getTargets')).rejects.toThrow('CDP socket closed');
    await expect(cdp.send('Target.getTargets')).rejects.toThrow('CDP socket closed');
  });
});
