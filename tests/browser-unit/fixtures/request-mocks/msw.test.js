import { HttpResponse, http as on } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { byAxios, byFetch, byHttp } from './ask.mjs';

const url = 'http://api.example.com/user';
const server = setupServer(on.get(url, () => HttpResponse.json({ name: 'John' })));
beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

test('fetch', async () => expect((await byFetch(url)).text).toBe('{"name":"John"}'));
test('http', async () => expect((await byHttp(url)).text).toBe('{"name":"John"}'));
test('axios', async () => expect((await byAxios(url)).data).toEqual({ name: 'John' }));
test('an answer for one test', async () => {
  server.use(on.get(url, () => new HttpResponse(null, { status: 500 })));
  expect((await byHttp(url)).status).toBe(500);
});
test('a wrong expectation is reported', async () =>
  expect(await byHttp(url)).toMatchObject({ status: 201 }));
