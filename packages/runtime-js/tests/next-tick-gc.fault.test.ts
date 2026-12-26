// Keep the child's sources in the vitest --changed graph.
import '../src/builtins/next-tick.ts';
import './next-tick-gc.mjs?raw';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('a chain of ticks releases arguments and reuses space mid-drain', { timeout: 60_000 }, () => {
  const program = fileURLToPath(new URL('./next-tick-gc.mjs', import.meta.url));
  for (const engine of ['node', 'guest']) {
    const out = execFileSync(
      process.execPath,
      ['--expose-gc', '--import', 'tsx', program, engine],
      {
        encoding: 'utf8',
        timeout: 25_000,
      },
    );
    const samples: [number, number, number][] = JSON.parse(out);
    expect(samples.map(([sum]) => sum)).toEqual([0, 256, 4096, 8192, 12288, 16384, 524288]);
    // One live 4 KiB argument plus room for unrelated host allocations. Retaining
    // all arguments costs 1 MiB at tick 256 and 64 MiB at tick 16384.
    const baseline = samples[0]![1];
    for (const [sum, bytes] of samples.slice(1)) {
      expect(bytes - baseline, `${engine} at tick ${sum}`).toBeLessThan(256 * 1024);
    }
    // Continue without buffers. Even cleared slots would take >= 2 MiB.
    const growth = samples.at(-1)![2] - samples.at(-2)![2];
    expect(growth, `${engine} heap growth`).toBeLessThan(1024 * 1024);
  }
});
