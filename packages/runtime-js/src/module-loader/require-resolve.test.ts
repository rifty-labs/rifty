import { expect, it } from 'vitest';
import { lookupOf } from './require-resolve.ts';

it('keeps each shared ancestor once, at its first position across workspace roots', () => {
  const paths = ['/ws/a/src', '/ws/a/node_modules', '/ws/b/src', '/ws/a/src'];
  expect(Array.from(lookupOf('pkg', { paths }) ?? [])).toEqual([
    '/ws/a/src/node_modules',
    '/ws/a/node_modules',
    '/ws/node_modules',
    '/node_modules',
    '/ws/b/src/node_modules',
    '/ws/b/node_modules',
  ]);
});

it('retains early entries and skips later duplicates across a large list', () => {
  const roots = Array.from({ length: 1000 }, (_, i) => `/ws/p${i}`);
  const paths = [...roots, ...roots];
  expect(Array.from(lookupOf('pkg', { paths }) ?? [])).toEqual([
    '/ws/p0/node_modules',
    '/ws/node_modules',
    '/node_modules',
    ...roots.slice(1).map((root) => `${root}/node_modules`),
  ]);
});
