import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { installChildCommandExecutor } from '../../../packages/runtime-js/src/builtins/child_process-commands.ts';
import {
  exec,
  execFile,
  execSync,
  fork,
  spawn,
} from '../../../packages/runtime-js/src/builtins/child_process.ts';
import { resetSyncMirror } from '../../../packages/runtime-js/src/builtins/fs-sync-mirror.ts';
import { writeFileSync } from '../../../packages/runtime-js/src/builtins/fs.ts';
import { promisify } from '../../../packages/runtime-js/src/builtins/util.ts';
import { createShellChildCommands } from '../../../packages/shell/src/child-commands.ts';
import { createExecChildCommands } from '../../../packages/shell/src/exec-commands.ts';

afterEach(() => resetSyncMirror());

describe('child_process.spawn', () => {
  it('runs a script and streams stdout', async () => {
    writeFileSync('/hello.js', "__stdout_write('hi from child\\n');");
    const child = spawn('node', ['/hello.js']);
    let out = '';
    child.stdout.on('data', (c) => {
      out += typeof c === 'string' ? c : new TextDecoder().decode(c as Uint8Array);
    });
    const code = await new Promise<number | null>((resolve) =>
      child.on('close', (c) => resolve(c as number | null)),
    );
    expect(out).toBe('hi from child\n');
    expect(code).toBe(0);
  });

  it('exit code 1 on thrown error', async () => {
    writeFileSync('/bad.js', "throw new Error('boom');");
    const child = spawn('node', ['/bad.js']);
    let err = '';
    child.stderr.on('data', (c) => {
      err += typeof c === 'string' ? c : new TextDecoder().decode(c as Uint8Array);
    });
    const code = await new Promise<number | null>((resolve) =>
      child.on('close', (c) => resolve(c as number | null)),
    );
    expect(code).toBe(1);
    expect(err).toContain('boom');
  });

  it('spawn with unknown command emits ENOENT and closes -2, as Node', async () => {
    const child = spawn('not-a-command');
    const error = await new Promise<Error & { code?: string }>((resolve) =>
      child.on('error', (e) => resolve(e as Error & { code?: string })),
    );
    const code = await new Promise<number | null>((resolve) =>
      child.on('close', (c) => resolve(c as number | null)),
    );
    expect(error.code).toBe('ENOENT');
    expect(error.message).toBe('spawn not-a-command ENOENT');
    expect(code).toBe(-2);
  });
});

describe('child_process.exec', () => {
  // exec runs `/bin/sh -c`: the shell a host installs (Workbench, parity harness).
  beforeAll(async () => {
    installChildCommandExecutor(createShellChildCommands());
    // The first `sh` loads ~130 modules through Vitest's main process: not the row's time (#1436).
    await import('../../../packages/shell/src/shell.ts');
  }, 60_000);
  afterAll(() => installChildCommandExecutor(null));

  it('buffers stdout/stderr into callback', async () => {
    writeFileSync('/say.js', "__stdout_write('ok');");
    await new Promise<void>((resolve, reject) => {
      // cwd: the test host's process.cwd() is not in the VFS.
      exec('node /say.js', { cwd: '/' }, (err, stdout, stderr) => {
        if (err) reject(err);
        try {
          expect(stdout).toBe('ok');
          expect(stderr).toBe('');
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    });
  });
});

describe('util.promisify of exec / execFile without the shell (goal I5)', () => {
  beforeAll(() => installChildCommandExecutor(createExecChildCommands()));
  afterAll(() => installChildCommandExecutor(null));

  it("gives Node's promise, rejected naming the shell, never a throw at the call", async () => {
    const uses = {
      exec: () => promisify(exec as never)('echo hi', { cwd: '/' }),
      execFile: () => promisify(execFile as never)('sh', ['-c', 'echo hi'], { cwd: '/' }),
    };
    for (const [name, use] of Object.entries(uses)) {
      let made: unknown;
      expect(() => {
        made = use();
      }, name).not.toThrow();
      await expect(made, name).rejects.toThrow(
        "Not implemented: sh (the shell is not in this sandbox: add the 'shell' capability",
      );
    }
  });

  it('its `child`, which Node always sets, throws the refusal on read', async () => {
    for (const made of [
      promisify(execFile as never)('sh', ['-c', 'echo hi'], { cwd: '/' }),
      promisify(exec as never)('echo hi', { cwd: '/' }),
    ] as (Promise<unknown> & { child?: unknown })[]) {
      made.catch(() => {});
      expect(() => made.child).toThrow(
        "Not implemented: sh (the shell is not in this sandbox: add the 'shell' capability",
      );
    }
  });
});

describe('child_process.fork', () => {
  it('returns a ChildProcess (IPC API present)', () => {
    writeFileSync('/c.js', "__stdout_write('forked');");
    const child = fork('/c.js');
    expect(typeof child.send).toBe('function');
    expect(typeof child.kill).toBe('function');
  });
});

describe('child_process.execSync', () => {
  // Post 2026-05-27 audit item #2: the in-realm `new Function(...)` fallback
  // was a silent stub (no exit code, no stdio isolation, no PID) and violated
  // CLAUDE.md "no silent stubs". Outside a SAB-capable kernel Worker the
  // function now throws `NotImplementedError`; the SAB happy path is the parity case
  // `sync-forms`.
  beforeAll(() => installChildCommandExecutor(createShellChildCommands()));
  afterAll(() => installChildCommandExecutor(null));

  it('throws NotImplementedError when SAB IPC is unavailable', () => {
    writeFileSync('/sync.js', "__stdout_write('sync');");
    expect(() => execSync('node /sync.js')).toThrowError(
      expect.objectContaining({
        name: 'NotImplementedError',
        feature: 'child_process.execSync',
      }) as unknown as Error,
    );
  });
});
