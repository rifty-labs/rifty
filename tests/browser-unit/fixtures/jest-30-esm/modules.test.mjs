import { readFileSync } from 'node:fs';
import { expect, jest, test } from '@jest/globals';
import common, { named } from './common.cjs';
import data from './esm.config.json' with { type: 'json' };
import * as live from './live.mjs';
import * as star from './star.mjs';

test('live bindings', () => {
  live.add();
  expect([live.count, star.count]).toEqual([1, 1]);
});

test('top-level await, export *, CommonJS, JSON', () => {
  expect(live.waited).toBe('late');
  expect(Object.keys(star)).toEqual(['add', 'count', 'own', 'waited']);
  expect([common.named, named]).toEqual([3, 3]);
  expect(data.testEnvironment).toBe('node');
});

test('import.meta and import()', async () => {
  expect(readFileSync(import.meta.filename, 'utf8')).toContain('import.meta and import()');
  expect(import.meta.jest).toBe(jest);
  expect(await import('./live.mjs')).toBe(live);
});

test('a mocked module', async () => {
  jest.unstable_mockModule('./mail.mjs', () => ({ send: () => 'mocked' }));
  const { greet } = await import('./greet.mjs');
  expect(greet()).toBe('mocked');
});

test('a name nobody exports', async () => {
  await import('./missing.mjs');
});

test('fails at its line', () => {
  expect(live.count).toBe(5);
});
