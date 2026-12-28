import nock from 'nock';
import { afterEach, expect, test } from 'vitest';
import { byAxios, byFetch, byHttp } from './ask.mjs';

const url = 'http://api.example.com/user';
const john = { name: 'John' };
afterEach(() => nock.cleanAll());

test.each([
  ['fetch', async () => (await byFetch(url)).text, JSON.stringify(john)],
  ['http', async () => (await byHttp(url)).text, JSON.stringify(john)],
  ['axios', async () => (await byAxios(url)).data, john],
])('%s', async (_name, ask, answer) => {
  const scope = nock('http://api.example.com').get('/user').reply(200, john);
  expect(await ask()).toEqual(answer);
  scope.done();
});
