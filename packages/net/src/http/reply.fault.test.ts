import { Buffer, NotImplementedError } from '@riftydev/io';
import { expect, it } from 'vitest';
import { exchange } from './exchange.fixture.ts';
import { Reply } from './reply.ts';
import type { ServerSocket } from './server-socket.ts';

const head = 'HTTP/1.1 200 OK\r\nContent-Length: 5\r\nX-Name: caf\xe9';
const separator = '\r\n\r\n';

it.each([0, 1, 2, 3, 4])('owns partial writes and splits the separator at %i', async (cut) => {
  const events: string[] = [];
  const reply = new Reply('GET', 1, {
    whole: () => events.push('whole'),
    gone: () => events.push('gone'),
  });
  const byte = Buffer.alloc(1);
  for (const char of head + separator.slice(0, cut)) {
    byte[0] = char.charCodeAt(0);
    reply.write(byte);
  }
  byte[0] = 0;
  reply.write(new Uint8Array());
  expect(reply.started).toBe(cut === 4);
  reply.write(Buffer.from(`${separator.slice(cut)}\r\n\r\n`));
  reply.whenReady(() => {
    events.push('ready');
    reply.write(Buffer.from('!'));
  });
  expect(reply.blocked).toBe(true);
  const response = await reply.response;
  expect(response.headers.get('x-name')).toBe('café');
  expect(await response.text()).toBe('\r\n\r\n!');
  expect(events).toEqual(['ready', 'whole']);
});

it('keeps the prefix intact when an interim status throws', async () => {
  const events: string[] = [];
  const reply = new Reply('GET', 1, {
    whole: () => events.push('whole'),
    gone: () => events.push('gone'),
  });
  reply.write(Buffer.from('HTTP/1.1 '));
  expect(() => reply.write(Buffer.from('100 Continue\r\n\r\n'))).toThrow(NotImplementedError);
  expect(reply.started).toBe(false);
  reply.write(Buffer.from('204 No Content\r\n\r\n'));
  expect((await reply.response).status).toBe(204);
  expect(events).toEqual(['whole']);
});

it('drops an unfinished head on client abort', async () => {
  const controller = new AbortController();
  const { req, reply } = exchange(new Request('http://localhost/', { signal: controller.signal }));
  const socket = req.socket as ServerSocket;
  socket.write(head);
  socket.write('\r\n\r');
  controller.abort();
  await expect(reply).rejects.toMatchObject({ code: 'ECONNRESET' });
  expect(socket.destroyed).toBe(true);
});

it('refuses a bad token across writes before delivering the body', async () => {
  const { req, reply } = exchange();
  const socket = req.socket as ServerSocket;
  socket.write('HTTP/1.1 200 OK\r\nBad');
  socket.write(' Name: x\r\n');
  socket.write('\r\nbody');
  await expect(reply).rejects.toMatchObject({ code: 'HPE_INVALID_HEADER_TOKEN' });
  expect(socket.destroyed).toBe(true);
});
