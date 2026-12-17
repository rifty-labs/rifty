import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The playground prebundles sql.js. Its glue must match net’s rebuilt binary.
describe('sql.js glue/wasm version pairing', () => {
  it('playground and @riftydev/net declare the same sql.js range', () => {
    const read = (rel: string): { dependencies?: Record<string, string> } =>
      JSON.parse(readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8'));
    const playground = read('../../package.json');
    const net = read('../../../../packages/net/package.json');
    const pins = JSON.parse(
      readFileSync(
        new URL('../../../../tools/publishing/sqlite-wasm.json', import.meta.url),
        'utf8',
      ),
    );
    expect(playground.dependencies?.['sql.js']).toBeDefined();
    expect(net.dependencies?.['sql.js']).toBe(pins.sqljs.version);
    expect(playground.dependencies?.['sql.js']).toBe(net.dependencies?.['sql.js']);
  });
});
