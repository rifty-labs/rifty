import http from 'node:http';
import request from 'supertest';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { app, ask, listen } from './app.mjs';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test('a request to a server of the test', async () => {
  const server = http.createServer(app);
  const port = await listen(server);
  expect(await ask(port, '/get')).toBe('200 GET /get ');
  expect(await ask(port, '/post', 'body')).toBe('200 POST /post body');
  await new Promise((closed) => server.close(closed));
  expect(vi.getTimerCount()).toBe(0);
});

test('supertest', async () => {
  const later = vi.fn();
  setTimeout(later, 1000);
  await request(app).get('/supertest').expect(200);
  expect(later).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1000);
  expect(later).toHaveBeenCalledOnce();
});
