import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { installFetchKeepalive } from '../../src/builtins/fetch-keepalive.ts';
import { loadBuiltin } from '../../src/builtins/index.ts';

it('does not capture Buffer at fetch bootstrap', () => {
  installFetchKeepalive({ fetch });
  const b = loadBuiltin('buffer')!;
  const saved = b.kMaxLength;
  try {
    b.kMaxLength = 1;
    const z = loadBuiltin('zlib') as unknown as typeof import('node:zlib');
    expect(() => z.gzipSync('abc')).toThrow(
      expect.objectContaining({ code: 'ERR_BUFFER_TOO_LARGE' }),
    );
  } finally {
    b.kMaxLength = saved;
  }
});

it('an abandoned stream and each exited child release their wasm state', { timeout: 60000 }, () => {
  const output = execFileSync(
    process.execPath,
    ['--expose-gc', '--import', 'tsx', fileURLToPath(new URL('./process-gc.mjs', import.meta.url))],
    { encoding: 'utf8' },
  );
  const result = JSON.parse(output);
  expect(result.native).toBe(0);
  expect(result.root).toBe(result.native);
  expect(result.counts).toEqual([1, 1, 11]);
  expect(result.retained).toBe(1);
  expect(result.processes).toEqual([11, 0]);
});
