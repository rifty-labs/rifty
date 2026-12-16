// Keep the child's sources in the vitest --changed graph.
import '../../src/builtins/fetch/install.ts';
import './abort-gc.mjs?raw';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

function rows(guest: boolean): unknown {
  const program = fileURLToPath(new URL('./abort-gc.mjs', import.meta.url));
  const args = guest ? ['--import', 'tsx', program, 'guest'] : [program];
  return JSON.parse(
    execFileSync(process.execPath, ['--expose-gc', ...args], {
      encoding: 'utf8',
      timeout: 25_000,
    }),
  );
}

it('fetch survives GC until abort and lets go at completion like Node', { timeout: 60_000 }, () => {
  const node = rows(false);
  expect(node).toEqual({
    headers: 'AbortError',
    body: 'AbortError',
    timeout: 'TimeoutError',
    upload: 'AbortError',
    stall: 'AbortError',
    finished: { collected: true, bodyUsed: true, aborted: false },
    failed: { error: 'TypeError', collected: true, aborted: false },
    cancel: true,
    dropped: { collected: true, closedByGC: true, aborted: false },
    headerFalsy: 'same reason',
    bodyFalsy: 'AbortError',
    bodyObject: 'same reason',
  });
  expect(rows(true)).toEqual(node);
});
