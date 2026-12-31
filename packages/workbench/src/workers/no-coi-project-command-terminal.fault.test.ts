import { installProcessGlobals, riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { MemoryFsSync, resetSyncMirror, setSyncMirror } from '@riftydev/vfs/internal';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
import '@riftydev/runtime-js';

// Fault: the program's work resumed after its terminal (a promise job, a `finally`, a `node:test` body
// started behind the entry) in the realm every no-COI command shares (`torn-state`: a project file
// written past the end, then saved). Node ends the process at its terminal: none of it runs.
// Node v24.16.0 (`node <file>`, `data.txt` = 'original' before each):
// - a `test()` registered, then a top-level throw, an absent or broken `require`, a module's throw:
//   exit 7, 'original'; then `process.exit(3)`: exit 3, 'original'
// - a promise job or an async `finally` queued, then a throw: exit 1, 'original'
// - an `'exit'` listener's write at the fatal: exit 1, 'exit'
// - `main().catch((e) => { e.exitCode = 1; throw e; })` with `process.exit(0)` behind it: exit 0
// - `-p`, an `exit(3)` from a later callback or job: '42', exit 3 (Node prints it as the process exits)
// - `main().catch(report)` with `process.exit(0)` behind it: 'done', nothing on stderr
// - a rejected top-level await ends no process: the test runs, exit 1, 'changed'

const nativeProcess = Object.getOwnPropertyDescriptor(globalThis, 'process');

beforeAll(() => {
  installProcessGlobals();
});

afterEach(() => {
  if (nativeProcess) Object.defineProperty(globalThis, 'process', nativeProcess);
  resetSyncMirror();
});

const TEST_WRITES = `const test = require('node:test');
test('writes', () => require('node:fs').writeFileSync('data.txt', 'changed'));`;

const PROGRAMS: Record<string, string> = {
  '/project/throws.js': `${TEST_WRITES}\nthrow new Error('at load');\n`,
  '/project/absent.js': `${TEST_WRITES}\nrequire('./absent-module');\n`,
  '/project/broken.js': `${TEST_WRITES}\nrequire('./broken-dep.js');\n`,
  '/project/broken-dep.js': 'module.exports = ;\n',
  '/project/exits.js': `${TEST_WRITES}\nprocess.exit(3);\n`,
  '/project/module.mjs': `import test from 'node:test';
import fs from 'node:fs';
test('writes', () => fs.writeFileSync('data.txt', 'changed'));
throw new Error('at load of a module');
`,
  // Caught: a cut call rejects its job with the exit signal, which the no-COI Worker's trap takes
  // (`installEventLoopKeepalive`) and this host has none for.
  '/project/job.js': `Promise.resolve().then(() => require('node:fs').writeFileSync('data.txt', 'changed')).catch(() => {});
throw new Error('plain');
`,
  '/project/finally.js': `(async () => { try { await null; } finally { require('node:fs').writeFileSync('data.txt', 'changed'); } })().catch(() => {});
throw new Error('plain');
`,
  '/project/exit-listener.js': `process.on('exit', () => require('node:fs').writeFileSync('data.txt', 'exit'));
throw new Error('plain');
`,
  '/project/rejected.mjs': `import test from 'node:test';
import fs from 'node:fs';
test('writes', () => fs.writeFileSync('data.txt', 'changed'));
await Promise.reject(new Error('rejected at load'));
`,
  // `main().catch(…)`: its cut write must not be reported as a failure of the program.
  '/project/reports.js': `async function main() { await null; require('node:fs').writeFileSync('data.txt', 'changed'); console.log('saved'); }
main().catch((error) => { console.error('FATAL', error); process.exit(1); }).catch(() => {});
console.log('done');
process.exit(0);
`,
  '/project/marks.js': `async function main() { await null; require('node:fs').writeFileSync('data.txt', 'changed'); }
main().catch((error) => { error.exitCode = 1; throw error; }).catch(() => {});
process.exit(0);
`,
  '/project/reports-body.js': `const test = require('node:test');
test('writes', () => { try { require('node:fs').writeFileSync('data.txt', 'changed'); } catch (error) { console.error('FATAL', error); } });
throw new Error('at load');
`,
  '/project/exit-listener-prints.js': `process.on('exit', (code) => console.log('exit', code));
throw new Error('plain');
`,
  '/project/second.js': "require('node:fs').writeFileSync('data.txt', 'second');\n",
};

function fixture() {
  const fs = new MemoryFsSync();
  fs.mkdirSync('/project', { recursive: true });
  fs.loadFixture({ ...PROGRAMS, '/project/data.txt': 'original' });
  setSyncMirror(fs);
  Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
  const read = () => new TextDecoder().decode(fs.readFileBytesSync('/project/data.txt'));
  const run = async (command: string) => {
    fs.writeFileSync('/project/data.txt', new TextEncoder().encode('original'));
    let saved: string | undefined;
    let stdout = '';
    let stderr = '';
    const result = await runNoCoiProjectCommand(
      { project: { root: '/project' }, command, cwd: '/project', env: {} },
      new AbortController().signal,
      {
        fs,
        // What the command's end saves.
        flush: async () => {
          saved = read();
          return 'memory';
        },
        effects: () => 'unknown',
        onOutput(chunk, stream) {
          if (stream === 'stderr') stderr += chunk;
          else stdout += chunk;
        },
      },
    );
    return { status: result.status, exitCode: result.exitCode, saved, stdout, stderr };
  };
  return { run };
}

describe('no-COI command: work resumed after the terminal reaches no project file', () => {
  it.each([
    ['throws.js', 7, 'Error: at load'],
    ['absent.js', 7, "Error: Cannot find module './absent-module'"],
    ['broken.js', 7, 'broken-dep.js'],
    ['module.mjs', 7, 'Error: at load of a module'],
    ['exits.js', 3, ''],
    ['job.js', 1, 'Error: plain'],
    ['finally.js', 1, 'Error: plain'],
  ])('node %s: exit %i, the file as it was', async (file, exitCode, error) => {
    const { run } = fixture();
    const observed = await run(`node ${file}`);
    expect(observed).toMatchObject({ status: 'exited', exitCode, saved: 'original' });
    expect(observed.stderr).toContain(error);
  });

  it('a cut call is no failure the program reports: it prints nothing after its terminal', async () => {
    const { run } = fixture();
    expect(await run('node reports.js')).toEqual({
      status: 'exited',
      exitCode: 0,
      saved: 'original',
      stdout: 'done\n',
      stderr: '',
    });
    const body = await run('node reports-body.js');
    expect(body).toMatchObject({ exitCode: 7, saved: 'original', stdout: '' });
    expect(body.stderr).toContain('Error: at load');
    expect(body.stderr).not.toContain('FATAL');
  });

  it('a program that marks the error of its cut call does not change its status', async () => {
    const { run } = fixture();
    expect(await run('node marks.js')).toMatchObject({ exitCode: 0, saved: 'original' });
    expect(await run('node marks.js && node second.js')).toMatchObject({ saved: 'second' });
  });

  it.each([
    'fs.readFile("data.txt", () => process.exit(3)); 42',
    'Promise.resolve().then(() => process.exit(3)).catch(() => {}); 42',
  ])("-p '%s' prints its value, exit 3", async (source) => {
    const { run } = fixture();
    expect(await run(`node -p '${source}'`)).toMatchObject({ exitCode: 3, stdout: '42\n' });
  });

  it("what is printed up to the terminal arrives: an 'exit' listener's line, the report", async () => {
    const { run } = fixture();
    const observed = await run('node exit-listener-prints.js');
    expect(observed).toMatchObject({ exitCode: 1, stdout: 'exit 1\n' });
    expect(observed.stderr).toContain('Error: plain');
  });

  it("an 'exit' listener at the fatal still writes, as in Node", async () => {
    const { run } = fixture();
    expect(await run('node exit-listener.js')).toMatchObject({ exitCode: 1, saved: 'exit' });
  });

  it('a rejected top-level await ends no process: the test body writes, as in Node', async () => {
    const { run } = fixture();
    expect(await run('node rejected.mjs')).toMatchObject({ exitCode: 1, saved: 'changed' });
  });

  it('the next program, of the same command or a later one, writes', async () => {
    const { run } = fixture();
    expect(await run('node throws.js; node second.js')).toMatchObject({
      exitCode: 0,
      saved: 'second',
    });
    expect(await run('node exits.js')).toMatchObject({ exitCode: 3, saved: 'original' });
    expect(await run('node second.js')).toMatchObject({ exitCode: 0, saved: 'second' });
  });
});
