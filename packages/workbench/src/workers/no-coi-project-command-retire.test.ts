import { type ChildProcess, spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

// ADR-0581, review round 3 (S1): within one command, a process that froze `Error` without
// changing a slot's value is followed by the next in-place `node` as on main (the frozen
// `Error` leaks to it, declared); one that changed a slot's value and froze it is followed
// by a named refusal. The realm retires after the command either way. Each case runs the
// real command in a fresh Node process: freezing `Error` would poison this test runner.

const here = fileURLToPath(new URL('.', import.meta.url));

interface Outcome {
  status: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  requiresTermination?: boolean;
  retire?: boolean;
}

// Async, so a row's timeout is a working hang guard (a sync child blocks the timer).
let running: ChildProcess | undefined;
afterEach(() => {
  running?.kill('SIGKILL');
});

// The runtime's graph (some 960 files) is built once: a row pays its process and its command.
const PROGRAM = `import '@riftydev/runtime-js';
import { riftyProcess } from '@riftydev/runtime-js/builtins/process';
import { MemoryFsSync, setSyncMirror } from '@riftydev/vfs/internal';
import { runNoCoiProjectCommand } from './no-coi-project-command.ts';
void (async () => {
const [files, command] = JSON.parse(process.argv[2]);
const fs = new MemoryFsSync();
fs.mkdirSync('/project', { recursive: true });
fs.loadFixture(files);
setSyncMirror(fs);
Object.defineProperty(globalThis, 'process', { configurable: true, value: riftyProcess });
let stdout = '';
let stderr = '';
const write = process.stdout.write.bind(process.stdout);
const result = await runNoCoiProjectCommand(
  { project: { root: '/project' }, command, cwd: '/project', env: {} },
  new AbortController().signal,
  { fs, flush: async () => 'memory', effects: () => 'unknown', onOutput(chunk, stream) { if (stream === 'stdout') stdout += chunk; else stderr += chunk; } },
);
write('@@' + JSON.stringify({ status: result.status, exitCode: result.exitCode, stdout, stderr, requiresTermination: result.requiresTermination, retire: result.retire }) + '@@');
process.exit(0);
})();
`;
let directory: string;
let program: string;
beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), 'rifty-retire-'));
  program = join(directory, 'program.mjs');
  // `process.binding` reads it beside the program.
  copyFileSync(
    fileURLToPath(
      new URL(
        '../../../runtime-js/src/builtins/node-members/generated/node-members.js',
        import.meta.url,
      ),
    ),
    join(directory, 'node-members.js'),
  );
  await build({
    stdin: { contents: PROGRAM, loader: 'ts', resolveDir: here },
    outfile: program,
    bundle: true,
    platform: 'node',
    format: 'esm',
    keepNames: true,
    ignoreAnnotations: true, // `sideEffects`: a bare import of the runtime stays
    banner: {
      js: "import { createRequire as hostRequire } from 'node:module'; const require = hostRequire(import.meta.url);",
    },
  });
}, 30_000); // the hang guard of `vitest.config.ts`: 0.7 s here
afterAll(() => rmSync(directory, { recursive: true, force: true }));

async function run(files: Record<string, string>, command: string): Promise<Outcome> {
  const child = spawn(process.execPath, [program, JSON.stringify([files, command])], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  running = child;
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (s: string) => {
    stdout += s;
  });
  child.stderr.setEncoding('utf8').on('data', (s: string) => {
    stderr += s;
  });
  await once(child, 'close');
  const json = /@@(.*)@@/su.exec(stdout)?.[1];
  if (json === undefined) throw new Error(`no outcome\n${stdout}\n${stderr}`);
  return JSON.parse(json) as Outcome;
}

const B = "console.log('b', new Error('ok').stack.split('\\n')[0]);\n";

// physical: a row ≤ 0.35 s here, 1.8 s on one core shared with 6 busy loops, margin 5.6× (#1994).
describe(
  'a later in-place node after the realm retired, in the same command',
  { timeout: 10_000 },
  () => {
    it('starts its children itself after a program that replaced both spawn methods', async () => {
      const out = await run(
        {
          '/project/a.cjs': `const { ChildProcess } = require('child_process');
          globalThis.own = [ChildProcess.prototype.spawn, process.binding('spawn_sync').spawn];
          ChildProcess.prototype.spawn = () => {}; process.binding('spawn_sync').spawn = () => {};`,
          '/project/b.cjs': `const now = [require('child_process').ChildProcess.prototype.spawn, process.binding('spawn_sync').spawn];
          console.log(now.map((spawn, i) => spawn === globalThis.own[i]).join());`,
        },
        'node a.cjs && node b.cjs',
      );
      expect(out).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'true,true\n' });
    });

    it.each([
      ['freeze', 1],
      ['seal', 0],
    ])(
      'never starts a child by a method another program left: Object.%s',
      async (lock, exitCode) => {
        const out = await run(
          {
            '/project/a.cjs': `const { ChildProcess } = require('child_process'); globalThis.own = ChildProcess.prototype.spawn;
          ChildProcess.prototype.spawn = () => {}; Object.${lock}(ChildProcess.prototype);`,
            '/project/b.cjs': `console.log(require('child_process').ChildProcess.prototype.spawn === globalThis.own);`,
          },
          'node a.cjs && node b.cjs',
        );
        expect(out).toMatchObject({ exitCode, stdout: exitCode ? '' : 'true\n' });
        if (exitCode) expect(out.stderr).toContain('a spawn method of child_process');
      },
    );

    it('keeps the program status when process.arch cannot be restored', async () => {
      const out = await run(
        {
          '/project/a.cjs': `Object.defineProperty(process, 'arch', { value: 'locked', configurable: false });
          console.log(require('os').arch()); process.exitCode = 9;`,
        },
        'node a.cjs',
      );
      expect(out).toMatchObject({
        status: 'exited',
        exitCode: 9,
        stdout: 'locked\n',
        requiresTermination: true,
        retire: true,
      });
    });

    it('names process when a locked arch prevents the next node in the same command', async () => {
      const out = await run(
        {
          '/project/a.cjs':
            "Object.defineProperty(process, 'arch', { value: 'locked', configurable: false }); console.log('a');",
          '/project/b.cjs': B,
        },
        'node a.cjs && node b.cjs',
      );
      expect(out).toMatchObject({
        exitCode: 1,
        stdout: 'a\n',
        requiresTermination: true,
        retire: true,
      });
      expect(out.stderr).toContain('no-coi.nodeAfterRetiredRealm');
      expect(out.stderr).toContain('process.arch changed and made read-only and non-configurable');
    });

    it('only attributes or extensibility lost (Object.freeze(Error)): it runs, as on main', async () => {
      const out = await run(
        { '/project/a.cjs': "Object.freeze(Error);\nconsole.log('a');\n", '/project/b.cjs': B },
        'node a.cjs && node b.cjs',
      );
      expect(out).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'a\nb Error: ok\n' });
      expect(out).toMatchObject({ requiresTermination: true, retire: true });
    });

    it("a slot's value lost (a hook, then Error frozen): the later node is refused by name", async () => {
      const out = await run(
        {
          '/project/a.cjs':
            "Error.prepareStackTrace = () => 'BAD';\nObject.freeze(Error);\nconsole.log('a');\n",
          '/project/b.cjs': B,
        },
        'node a.cjs && node b.cjs',
      );
      expect(out).toMatchObject({
        exitCode: 1,
        stdout: 'a\n',
        requiresTermination: true,
        retire: true,
      });
      expect(out.stderr).toContain('no-coi.nodeAfterRetiredRealm');
      expect(out.stderr).toContain('Error.prepareStackTrace');
    });

    it.each([
      [
        'another hook in the sealed Error of the process before it, then frozen',
        [
          "Error.prepareStackTrace = () => 'A';\nObject.seal(Error);\n",
          "Error.prepareStackTrace = () => 'BAD';\nObject.freeze(Error);\n",
        ],
      ],
      [
        'a setter of its own on the slot, non-configurable',
        [
          "Error.prepareStackTrace = () => 'A';\nObject.defineProperty(Error, 'prepareStackTrace', { set() {}, configurable: false });\n",
        ],
      ],
    ])('%s: the next node is refused by name', async (_label, programs) => {
      const names = programs.map((_, index) => `p${index}.cjs`);
      const out = await run(
        {
          ...Object.fromEntries(programs.map((text, index) => [`/project/${names[index]}`, text])),
          '/project/b.cjs': B,
        },
        [...names, 'b.cjs'].map((name) => `node ${name}`).join(' && '),
      );
      expect(out).toMatchObject({ exitCode: 1, stdout: '', retire: true });
      expect(out.stderr).toContain('no-coi.nodeAfterRetiredRealm');
      expect(out.stderr).toContain('Error.prepareStackTrace');
    });

    it('with a frozen Error.prototype the refusal still names itself (N2)', async () => {
      const out = await run(
        {
          '/project/a.cjs':
            "Error.stackTraceLimit = 3;\nObject.freeze(Error);\nObject.freeze(Error.prototype);\nconsole.log('a');\n",
          '/project/b.cjs': B,
        },
        'node a.cjs; node b.cjs',
      );
      expect(out.stderr).toContain('no-coi.nodeAfterRetiredRealm');
      expect(out.stderr).toContain('Error.stackTraceLimit');
      // Not V8's `Cannot assign to read only property 'name'`, which quotes the refusal's text.
      expect(out.stderr).not.toContain('read only');
    });

    it('a signal queued before exit() runs no listener, there or in the next node', async () => {
      const out = await run(
        {
          '/project/a.cjs': `process.on('SIGTERM', () => console.log('late'));
          process.kill(process.pid); console.log('a'); process.exit(3);`,
          '/project/b.cjs': "require('timers').setTimeout(() => console.log('b'), 50);\n",
        },
        'node a.cjs ; node b.cjs',
      );
      expect(out).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'a\nb\n' });
    });

    it('a fatal signal to itself ends the program there, with status 128+n', async () => {
      const out = await run(
        {
          '/project/a.cjs': "console.log('a'); process.kill(process.pid); console.log('late');\n",
        },
        'node a.cjs',
      );
      expect(out).toMatchObject({ status: 'exited', exitCode: 143, stdout: 'a\n' });
    });

    // Review round 4, N1: the value goes back alone when only the attributes cannot.
    const READ =
      "console.log('b', Object.isFrozen(Error), Error.stackTraceLimit, typeof Error.prepareStackTrace, new Error('ok').stack.split('\\n')[0]);\n";
    const NODE_B = 'b false 10 function Error: ok\n';
    it.each([
      ['sealed, slot still writable', 'Error.stackTraceLimit = 3;\nObject.seal(Error);'],
      ['a hook, then sealed', "Error.prepareStackTrace = () => 'BAD';\nObject.seal(Error);"],
      [
        'made non-configurable, still writable',
        "Error.stackTraceLimit = 3;\nObject.defineProperty(Error, 'stackTraceLimit', { configurable: false });",
      ],
    ])("%s: the later node runs and reads Node's values", async (_label, guest) => {
      const out = await run(
        { '/project/a.cjs': `${guest}\nconsole.log('a');\n`, '/project/b.cjs': READ },
        'node a.cjs && node b.cjs',
      );
      expect(out, out.stderr).toMatchObject({
        status: 'exited',
        exitCode: 0,
        stdout: `a\n${NODE_B}`,
      });
      expect(out).toMatchObject({ requiresTermination: true, retire: true });
    });

    it.each([
      [
        'frozen after a change',
        'Error.stackTraceLimit = 3;\nObject.freeze(Error);',
        'Error.stackTraceLimit changed and made read-only and non-configurable',
      ],
      [
        'deleted, then Error made non-extensible',
        'delete Error.prepareStackTrace;\nObject.preventExtensions(Error);',
        'Error.prepareStackTrace deleted while Error is not extensible',
      ],
      [
        // V8 reads the limit as data only: with the getter, b's error would have no stack.
        'a non-configurable getter reading the original value',
        "Object.defineProperty(Error, 'stackTraceLimit', { get: () => 10, configurable: false });",
        'Error.stackTraceLimit replaced by a non-configurable accessor',
      ],
    ])('%s: the refusal says what happened', async (_label, guest, text) => {
      const out = await run(
        { '/project/a.cjs': `${guest}\nconsole.log('a');\n`, '/project/b.cjs': READ },
        'node a.cjs && node b.cjs',
      );
      expect(out).toMatchObject({ exitCode: 1, stdout: 'a\n' });
      expect(out.stderr).toContain(text);
    });
  },
);
