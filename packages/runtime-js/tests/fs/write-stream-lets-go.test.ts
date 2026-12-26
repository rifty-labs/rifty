/**
 * What a `WriteStream` keeps of a removed tree (ADR-0645): its own file while it is open and in use, nothing
 * once it is closed or dropped, and never the file beside it. In a process of its own for `--expose-gc`.
 */
// The child process loads it; imported here so `vitest --changed` relates this test to it.
import '../../src/builtins/fs-streams';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('a write stream keeps its open file alone', { timeout: 60_000 }, () => {
  const program = fileURLToPath(new URL('./write-stream-lets-go-rifty.mjs', import.meta.url));
  const out = execFileSync(process.execPath, ['--expose-gc', '--import', 'tsx', program], {
    encoding: 'utf8',
  });
  expect(JSON.parse(out)).toEqual([
    'dropped: free free',
    'closed: free free',
    'open: held free',
    'streams 2',
  ]);
});
