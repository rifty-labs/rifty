import { execFile } from 'node:child_process';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';

// Opt-in: tests/integration/async-context-rewrite/README.md.
const root = resolve(import.meta.dirname, '../..');
const run = join(import.meta.dirname, 'async-context-rewrite/run.ts');
const PARTS = 4;

describe.skipIf(process.env.RIFTY_ASYNC_CONTEXT_DIFFERENTIAL !== '1')(
  'the async context rewrite against its source',
  () => {
    const corpus = process.env.RIFTY_TEST262 ? ['test262', 'wrapped'] : [];
    if (process.env.RIFTY_JS_TREES) corpus.push('trees');
    it.each(['programs', ...corpus])(
      '%s',
      async (kind) => {
        const reports = await Promise.all(
          Array.from({ length: PARTS }, async (_, part) => {
            const args = [
              '--no-warnings',
              '--experimental-vm-modules',
              '--import',
              'tsx',
              run,
              kind,
              String(part),
              String(PARTS),
            ];
            const { stdout } = await promisify(execFile)(process.execPath, args, {
              cwd: root,
              maxBuffer: 1 << 28,
            });
            return JSON.parse(stdout) as { rewritten: number; differ: string[] };
          }),
        );
        for (const { rewritten } of reports) expect(rewritten).toBeGreaterThan(1000);
        expect(reports.flatMap(({ differ }) => differ)).toEqual([]);
      },
      600_000,
    );
    // One error in several stores: Node's store or none, never another's.
    it.each([0, 1, 2])(
      'rejections, seed %i',
      async (seed) => {
        const script = join(import.meta.dirname, 'async-context-rewrite/rejections.ts');
        const told = async (mode: 'node' | 'rifty', part: number) => {
          const args = ['--import', 'tsx', script, mode, String(seed), String(part), '2'];
          const { stdout } = await promisify(execFile)(process.execPath, args, {
            cwd: root,
            maxBuffer: 1 << 28,
          });
          return stdout.split('\n').map((line) => JSON.parse(line) as [string, string[]]);
        };
        const sides = await Promise.all(
          [0, 1].map((part) => Promise.all([told('node', part), told('rifty', part)])),
        );
        let same = 0;
        for (const [node, rifty] of sides)
          node.forEach(([text, stores], i) => {
            const got = rifty[i]?.[1] ?? [];
            if (got.join() === stores.join()) same++;
            else
              expect([
                text,
                got.map((store, n) => (store === 'undefined' ? stores[n] : store)),
              ]).toEqual([text, stores]);
          });
        expect(same).toBeGreaterThan(10_000);
      },
      600_000,
    );
  },
);
