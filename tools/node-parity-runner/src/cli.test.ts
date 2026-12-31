import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, onTestFinished } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const guest = (code: string) => `export default { code: ${JSON.stringify(code)} };`;
const passes = guest('console.log(1)');
/** Matches, then runs `code` on the rifty side only: there the case shares the loop's process. */
const passesThen = (code: string) =>
  guest(`console.log(1); if (!__filename.includes('rifty-parity-')) { ${code} }`);
let dir: string | undefined;

afterEach(() => {
  if (dir) rmSync(dir, { recursive: true });
  dir = undefined;
});

/** The arguments of the CLI over `files`, run in the order of their names. */
function cli(files: Record<string, string>): string[] {
  dir = mkdtempSync(join(tmpdir(), 'parity-cli-'));
  writeFileSync(join(dir, 'package.json'), '{ "type": "module" }');
  for (const [name, source] of Object.entries(files)) writeFileSync(join(dir, name), source);
  return ['tools/node-parity-runner/src/cli.ts', '.case.ts', dir];
}

function run(files: Record<string, string>): { status: number | null; output: string } {
  const { status, stdout, stderr } = spawnSync(join(root, 'node_modules/.bin/tsx'), cli(files), {
    cwd: root,
    encoding: 'utf8',
  });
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
  ['a case exits with 0', passes, guest('process.exit(0)')],
  [
    'a case exits with 0 and its exit listener keeps the code',
    passes,
    guest('process.on("exit", (code) => { process.exitCode = code }); process.exit(0)'),
  ],
  [
    'a case takes off the exit listeners and exits with 0',
    passes,
    guest('process.removeAllListeners("exit"); process.exit(0)'),
  ],
  [
    'a case writes to the report and exits with 0',
    passes,
    guest('process.getBuiltinModule("fs").writeSync(3, "done 0\\n"); process.exit(0)'),
  ],
  ...[
    'process.exit(3)',
    'process.reallyExit(0)',
    'process.abort()',
    'process.kill(process.pid, "SIGKILL")',
    'setImmediate(() => process.exit(0))',
    'setImmediate(() => { throw new Error("late") })',
  ].map(
    (code) =>
      [`a case that matches runs ${code}`, passes, passesThen(code)] as [string, string, string],
  ),
])('fails a run cut short: %s', (_, first, second) => {
  const { status, output } = run({ 'a.case.ts': first, 'b.case.ts': second, 'c.case.ts': passes });
  expect(output).toContain('✓ a.case.ts');
  expect(output).not.toContain('c.case.ts');
  expect(status).toBe(1);
  expect(output).toContain('run cut short: 1 of 3 case(s), during b.case.ts');
});

it.each(['SIGINT', 'SIGTERM', 'SIGHUP'] as const)(
  'takes the case down with it on %s',
  async (signal) => {
    const loops = `
      import { writeSync } from 'node:fs';
      process.on('${signal}', () => {});
      writeSync(1, 'case in ' + process.pid + ';');
      for (;;);
    `;
    const runner = spawn(process.execPath, ['--import', 'tsx', ...cli({ 'a.case.ts': loops })], {
      cwd: root,
    });
    let output = '';
    let casePid: number | undefined;
    onTestFinished(() => {
      runner.kill('SIGKILL');
      try {
        if (casePid) process.kill(casePid, 'SIGKILL');
      } catch {} // gone, as it should be
    });
    runner.stderr.on('data', (chunk) => {
      output += chunk;
    });
    runner.stdout.on('data', (chunk) => {
      output += chunk;
      if (casePid) return;
      casePid = Number(/case in (\d+);/.exec(output)?.[1]) || undefined;
      if (casePid) runner.kill(signal);
    });
    // The case holds the same stdout: it closes when both are gone.
    const [status] = await once(runner, 'close');
    expect(output).toContain('run cut short: 0 of 1 case(s), during a.case.ts');
    expect(status).toBe(1);
  },
);

it.each([
  [
    'sets the code to 0',
    guest('process.on("exit", () => { process.exitCode = 0 }); console.log(1)'),
  ],
  ['exits with 0', passesThen('process.on("exit", () => process.exit(0))')],
  ['ends the process with 0', passesThen('process.on("exit", () => process.reallyExit(0))')],
])('fails a run whose passing case left an exit listener that %s', (_, first) => {
  const { status, output } = run({
    'a.case.ts': first,
    'b.case.ts': "export default { code: 'console.log(1)', expected: '2' };",
  });
  expect(output).toContain('1 case(s) failed');
  expect(output).not.toContain('run cut short');
  expect(status).toBe(1);
});

it.each([
  [
    'of a case file sets a code',
    `process.on('exit', () => { process.exitCode = 3 }); ${passes}`,
    '3',
  ],
  ['of a case sets a code', passesThen('process.on("exit", () => { process.exitCode = 3 })'), '3'],
  ['throws', passesThen('process.on("exit", () => { throw new Error("called twice") })'), '1'],
  ['aborts', passesThen('process.on("exit", () => process.abort())'), 'SIGABRT'],
])('fails a run of matching cases when an exit listener %s', (_, first, ending) => {
  const { status, output } = run({
    'a.case.ts': first,
    'b.case.ts': passes,
  });
  expect(output).toContain('all cases match');
  expect(output).toContain(`the cases' process ended with ${ending}`);
  expect(status).toBe(1);
});

it('passes a run whose case left an exitCode', () => {
  const { status, output } = run({
    'a.case.ts': `process.exitCode = 3; ${passes}`,
    'b.case.ts': passes,
  });
  expect(output).toContain('all cases match');
  expect(status).toBe(0);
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
