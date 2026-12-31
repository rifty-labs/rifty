import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

const outside = readFileSync('outside.txt', 'utf8').trim();

test("the request's signal is of jsdom 20, which has no throwIfAborted", () => {
  expect(new Request(outside).signal).toBeInstanceOf(AbortSignal);
  expect(AbortSignal.prototype.throwIfAborted).toBeUndefined();
});

test.each([
  ['a URL', () => fetch(`${outside}/url`), 'outside /url'],
  ['a Request', () => fetch(new Request(`${outside}/request`)), 'outside /request'],
  ['a body', () => fetch(`${outside}/body`, { method: 'POST', body: 'up' }), 'outside /body'],
])('fetch of %s goes out', async (_name, ask, answer) => {
  expect(await (await ask()).text()).toBe(answer);
});

test('a jsdom signal is no signal of RequestInit', async () => {
  await expect(
    fetch(`${outside}/signal`, { signal: new AbortController().signal }),
  ).rejects.toThrow(
    'RequestInit: Expected signal ("AbortSignal {}") to be an instance of AbortSignal.',
  );
});
