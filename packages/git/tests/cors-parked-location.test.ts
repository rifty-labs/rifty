/** The browser's origin in a realm whose programs no longer see `location` (ADR-0634). */
import { parkHostGlobals } from '@riftydev/io/internal/primitives';
import { expect, it } from 'vitest';
import { assertCorsReachable } from '../src/errors.ts';

it('names the missing CORS proxy after the realm hid `location`', () => {
  Reflect.set(globalThis, 'location', { origin: 'https://app.example' });
  parkHostGlobals();
  Reflect.deleteProperty(globalThis, 'location');
  expect(() => assertCorsReachable('https://github.com/a/b.git', '')).toThrow(/git\.cors/);
  expect(() => assertCorsReachable('https://app.example/a/b.git', '')).not.toThrow();
});
