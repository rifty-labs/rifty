import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const loaderSource = readFileSync(fileURLToPath(new URL('./index.ts', import.meta.url)), 'utf8');

describe('public loader bundling guards', () => {
  it('explicitly registers runtime-js builtins before it makes a loader', () => {
    expect(loaderSource).toContain('ensureRuntimeJsBuiltinsRegistered');
    expect(loaderSource.indexOf('ensureRuntimeJsBuiltinsRegistered();')).toBeLessThan(
      loaderSource.indexOf('return create(vfs, opts)'),
    );
  });
});
