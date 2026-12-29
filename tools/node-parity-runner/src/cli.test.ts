import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const passes = "export default { code: 'console.log(1)' };";
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true });
  dir = undefined;
});

/** The CLI over `files`, run in the order of their names. */
function run(files: Record<string, string>): { status: number | null; output: string } {
  dir = mkdtempSync(join(tmpdir(), 'parity-cli-'));
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  const { status, stdout, stderr } = spawnSync(
    join(root, 'node_modules/.bin/tsx'),
    ['tools/node-parity-runner/src/cli.ts', '.case.ts', dir],
    { cwd: root, encoding: 'utf8' },
  );
  return { status, output: stdout + stderr };
}

it('passes a run of every selected case', () => {
  const { status, output } = run({ 'a.case.ts': passes, 'b.case.ts': passes });
  expect(output).toContain('all cases match');
  expect(status).toBe(0);
});

it.each([
  [
    'a case left its uncaughtException listener and the next one does not load',
    "export default { code: `process.on('uncaughtException', () => {}); console.log(1)` };",
    "throw new Error('does not load');",
  ],
  [
    'a case file catches its own failure to load',
    passes,
    "process.on('uncaughtException', () => {}); throw new Error('does not load');",
  ],
  ['a case file exits with 0', passes, 'process.exit(0);'],
])('fails a run cut short: %s', (_, first, second) => {
  const { status, output } = run({ 'a.case.ts': first, 'b.case.ts': second, 'c.case.ts': passes });
  expect(output).toContain('✓ a.case.ts');
  expect(output).not.toContain('c.case.ts');
  expect(status).toBe(1);
  expect(output).toContain('run cut short: 1 of 3 case(s)');
});

it('fails the case that leaves a request waiting for a lock, not the one that then hangs', () => {
  const waits = `
    const { locks } = navigator;
    locks.request('held', () => new Promise(() => {}));
    locks.request('held', () => {});
    console.log(1);
  `;
  const { status, output } = run({
    'a.case.ts': `export default { code: ${JSON.stringify(waits)} };`,
    'b.case.ts': passes,
  });
  expect(status).toBe(1);
  expect(output).toContain('a.case.ts leaked a request that waits for the lock held');
});
