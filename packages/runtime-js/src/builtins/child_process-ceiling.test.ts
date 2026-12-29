/**
 * F09 — spawn-ceiling contract (Q-2026-05-30-063).
 *
 * Pins the IMPOSSIBLE side of the opencode tool-execution ceiling as a
 * behavioral contract, not prose. Every fundamentally-impossible opencode
 * tool transitively hits `child_process.spawn` of a real binary:
 *   - the git tool   -> `Git.run` -> `ChildProcess.make('git', ...)`
 *   - the bash tool  -> `ChildProcess.make('bash', ['-c', ...])`
 *   - the ripgrep tool -> the ripgrep BINARY
 * runtime-js alone (no host executor, ADR-0595) has no `git` and no `bash`, so
 * spawning either fails as Node fails on a machine without it (with the shell's
 * executor `git` runs, `bash` is still ENOENT):
 * an `'error'` with ENOENT, `'close'` with -2, nothing on stderr
 * (parity: cases/child_process/missing-command-error). It MUST NOT fake-succeed.
 *
 * This is a CONFORMANCE (rifty browser-ceiling) contract, NOT a Node-parity
 * case: real Node WOULD spawn `git`, so a parity diff is the wrong tool here.
 * We assert on `git` / `bash` only — both always fall through, independent of
 * the kernel-worker / SAB capability gate (which only ever routes
 * `node <script>` to the Worker path). We deliberately do NOT assert on a
 * `node`-routed command because its path is env-dependent.
 *
 * opencode is NOT vendored; we test rifty's own spawn boundary, which is the
 * substrate the impossible tools would hit.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { coverage } from '../module-loader/coverage-edits.ts';
import { spawnOptions } from './child_process-spawn-options.ts';
import { snapshotChildEnvironment } from './child_process-worker.ts';
import { ChildProcess_ as ChildProcess, execFile, fork, spawn } from './child_process.ts';
import { resetSyncMirror } from './fs-sync-mirror.ts';
import { writeFileSync } from './fs.ts';

const TOOLCHAIN_REALM = Symbol.for('rifty.runtime-js.sandbox-toolchain.v1');

afterEach(() => {
  resetSyncMirror();
  Reflect.deleteProperty(globalThis, TOOLCHAIN_REALM);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/**
 * Drain a child's stderr and resolve with its exit code + the full stderr on
 * close. `stderr` is read from the closure AFTER the `'close'` promise
 * settles, not captured at resolve time: the same-realm fallback emits
 * `'close'` synchronously from `finish()` while the Readable flushes its
 * buffered `'data'` on the following microtask, so capturing inside the
 * `resolve(...)` call would race ahead of the data and read `''`.
 */
async function collect(
  child: ReturnType<typeof spawn>,
): Promise<{ code: number | null; stderr: string; error: unknown }> {
  let stderr = '';
  let error: unknown;
  child.on('error', (e) => {
    error = e;
  });
  child.stderr.on('data', (c) => {
    stderr += typeof c === 'string' ? c : new TextDecoder().decode(c as Uint8Array);
  });
  const code = await new Promise<number | null>((resolve) => {
    child.on('close', (c) => resolve(c as number | null));
  });
  return { code, stderr, error };
}

describe('spawn ceiling (F09 / Q-2026-05-30-063) — impossible tools are walled off', () => {
  it('does not claim a script fallback when refusing an unavailable executable', async () => {
    vi.stubGlobal('crossOriginIsolated', false);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await collect(spawn('git', ['status']));
    expect(warn).not.toHaveBeenCalled();

    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    await collect(spawn('git', ['status']));
    await collect(spawn('git', ['status']));
    expect(warn).not.toHaveBeenCalled();
  });

  it.each([
    // The substrate of opencode's git tool (Git.run -> ChildProcess.make('git')).
    ['git', ['status']],
    // The substrate of opencode's bash tool: this machine has sh, not bash.
    ['bash', ['-c', 'echo hi']],
  ])("spawn('%s') fails as Node does on a machine without it", async (command, args) => {
    const { code, stderr, error } = await collect(spawn(command, args));
    expect(error).toMatchObject({
      code: 'ENOENT',
      errno: -2,
      syscall: `spawn ${command}`,
      path: command,
      spawnargs: args,
      message: `spawn ${command} ENOENT`,
    });
    expect(code).toBe(-2);
    expect(stderr).toBe('');
  });

  it('refuses a domain in the second process of a realm by name: the module is over the first', async () => {
    (await import('./index.ts')).ensureRuntimeJsBuiltinsRegistered();
    writeFileSync('/ceiling-domain.js', "require('node:domain');");
    writeFileSync('/ceiling-domain-made.js', "require('node:domain').create();");
    const first = await collect(spawn('node', ['/ceiling-domain.js']));
    expect(first).toEqual({ code: 0, stderr: '', error: undefined });
    const second = await collect(spawn('node', ['/ceiling-domain-made.js']));
    expect(second.code).toBe(1);
    expect(second.stderr).toContain('Not implemented: child_process.same-realm.domain');
  });

  it('keeps node-script stdin a real pipe on the in-realm fallback', async () => {
    writeFileSync(
      '/ceiling-stdin.js',
      "process.stdin.on('data', (chunk) => process.stdout.write(chunk));",
    );
    const child = spawn('node', ['/ceiling-stdin.js']);
    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += typeof chunk === 'string' ? chunk : new TextDecoder().decode(chunk as Uint8Array);
    });
    const closed = new Promise<void>((resolve) => child.once('close', () => resolve()));

    child.stdin.write('x');
    child.stdin.end();

    await closed;
    expect(stdout).toBe('x');
  });
});

// Node runs the program stdin delivers; a same-realm child has no eval launch: never a silent no-op.
describe('a program on stdin without a Worker route', () => {
  it.each([[[]], [['-']], [['-p']]])('%j', (args) => {
    expect(() => spawn('node', args)).toThrow(
      expect.objectContaining({ feature: 'child_process.spawn.eval.same-realm' }),
    );
  });
});

it('one ChildProcess starts once, also when its start failed', async () => {
  const child = new ChildProcess();
  const closed = new Promise((resolve) => child.on('close', resolve));
  child.on('error', () => undefined);
  const options = { file: 'no-such-program', args: ['no-such-program'], envPairs: [] };
  expect(child.spawn(options)).toBe(-2);
  expect(child.pid).toBeUndefined();
  expect(() => child.spawn(options)).toThrow('child_process.ChildProcess.spawn');
  await closed;
});

describe('no-COI toolchain without a Service Worker', () => {
  it.each(['script', 'eval', 'inherit', 'aborted'])(
    'reports a failed %s launch on the child',
    async (kind) => {
      Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
      const signal = new AbortController();
      if (kind === 'aborted') signal.abort();
      const child = spawn('node', kind === 'eval' ? ['-e', '0'] : ['child.cjs'], {
        stdio: kind === 'inherit' ? 'inherit' : 'pipe',
        signal: signal.signal,
      });
      expect(child.pid).toBeUndefined();
      expect(child.exitCode).toBeNull();
      const seen: unknown[] = [];
      for (const name of ['spawn', 'exit', 'error', 'close'])
        child.on(name, (...args: unknown[]) => seen.push([name, ...args]));
      signal.abort();
      await new Promise<void>((resolve) => child.once('close', () => resolve()));
      expect(seen).toEqual([
        [
          'error',
          expect.objectContaining({
            name: 'NotImplementedError',
            feature: 'child_process.spawn.service-worker',
          }),
        ],
        ['close', -38, null],
      ]);
      expect(child.exitCode).toBe(-38);
      expect(Boolean(child.stdout)).toBe(kind !== 'inherit');
    },
  );
  it.each([true, false])('closes the failed fork IPC channel, silent=%s', async (silent) => {
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    const child = fork('child.cjs', [], { silent });
    const events: unknown[] = [];
    expect(child.stdio.map(Boolean)).toEqual([silent, silent, silent, false]);
    expect(child.pid).toBeUndefined();
    for (const name of ['spawn', 'error', 'exit', 'close', 'disconnect'])
      child.on(name, () => events.push([name, child.exitCode, child.connected]));
    await Promise.all(
      ['close', 'disconnect'].map(
        (name) => new Promise<void>((resolve) => child.once(name, () => resolve())),
      ),
    );
    expect(events).toEqual([
      ['error', -38, true],
      [silent ? 'disconnect' : 'close', -38, false],
      [silent ? 'close' : 'disconnect', -38, false],
    ]);
  });
  it('a refused fork takes messages until its failure is told, as Node', async () => {
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    const events: unknown[] = [];
    const child = fork('child.cjs');
    child.on('error', (e) => {
      const { feature, code } = e as { feature?: string; code?: string };
      events.push(feature ?? code);
    });
    child.on('close', () => events.push('close'));
    child.on('disconnect', () => events.push(['disconnect', child.connected, child.channel]));
    expect([child.connected, typeof child.channel]).toEqual([true, 'object']);
    expect(child.send?.({ a: 1 })).toBe(true);
    expect(child.send?.({ a: 1 }, (e: unknown) => events.push((e as { code?: string }).code))).toBe(
      true,
    );
    await new Promise<void>((resolve) => child.once('disconnect', () => resolve()));
    expect(events).toEqual([
      'child_process.spawn.service-worker',
      'EPIPE',
      'EPIPE',
      'close',
      ['disconnect', false, null],
    ]);
    child.disconnect?.();
    expect(events.at(-1)).toBe('ERR_IPC_DISCONNECTED');
    expect(child.send?.({ a: 1 }, () => {})).toBe(false);
  });
  it.each(['error', 'end'])('a pipe destroyed at %s does not hold the close', async (at) => {
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    const child = spawn('node', ['child.cjs']);
    child.on('error', () => at === 'error' && child.stdout.destroy());
    child.stdout.on('end', () => child.stdout.destroy());
    expect(await new Promise((resolve) => child.once('close', resolve))).toBe(-38);
  });
  it('disconnect() on a refused fork closes its channel once', async () => {
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    const child = fork('child.cjs');
    const events: unknown[] = [];
    child.on('error', () => events.push(['error', child.connected]));
    child.on('disconnect', () => events.push('disconnect'));
    child.disconnect?.();
    expect(child.connected).toBe(false);
    await new Promise<void>((resolve) => child.once('close', () => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(events).toEqual([['error', false], 'disconnect']);
  });
  it('execFile reports the same error to its callback and listeners before closing pipes', async () => {
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    const events: unknown[] = [];
    const child = execFile('node', ['child.cjs'], (e, out, err) =>
      events.push(['callback', e, out, err]),
    );
    child.on('error', (e) => events.push(['error', e]));
    child.on('close', () => events.push('child'));
    child.stderr.on('close', () => events.push('stderr'));
    child.stdout.on('close', () => events.push('stdout'));
    await new Promise<void>((resolve) => child.stdin.once('close', () => resolve()));
    const error = expect.objectContaining({ feature: 'child_process.spawn.service-worker' });
    expect(events).toEqual([
      ['callback', error, '', ''],
      ['error', error],
      'stderr',
      'child',
      'stdout',
    ]);
  });
  it('finishes the two pipe sockets before closing the handles', async () => {
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    const child = spawn('node', ['child.cjs']);
    const seen: string[] = [];
    child.on('error', () => seen.push('error'));
    child.on('close', () => seen.push('close'));
    for (const slot of ['stdout', 'stderr'] as const)
      for (const event of ['end', 'finish', 'close'])
        child[slot].on(event, () => seen.push(`${slot}.${event}`));
    await new Promise<void>((resolve) => child.stdin.once('close', () => resolve()));
    expect(seen).toEqual([
      'error',
      'stdout.end',
      'stdout.finish',
      'stderr.end',
      'stderr.finish',
      'stderr.close',
      'close',
      'stdout.close',
    ]);
  });
  it('keeps argument validation synchronous', () => {
    Object.defineProperty(globalThis, TOOLCHAIN_REALM, { value: true, configurable: true });
    expect(() => spawn('node', ['-e', '0'], { stdio: ['ipc', 'pipe', 'pipe'] })).toThrow(
      expect.objectContaining({ feature: 'child_process.spawn.stdio' }),
    );
  });
});

it('a child in its parent’s realm is not measured: refused before it starts, not run without a word', () => {
  writeFileSync('/covered.cjs', '');
  const env = { NODE_V8_COVERAGE: 'cov' };
  expect(() => spawn('node', ['/covered.cjs'], { env })).toThrow(
    'Not implemented: NODE_V8_COVERAGE',
  );
});

it('a measured program’s child is refused in its realm, though it asks for no coverage', () => {
  writeFileSync('/plain.cjs', '');
  coverage.process = { write() {}, stop() {} };
  try {
    expect(() => spawn('node', ['/plain.cjs'], { env: { NODE_V8_COVERAGE: '' } })).toThrow(
      'Not implemented: NODE_V8_COVERAGE',
    );
  } finally {
    coverage.process = undefined;
  }
});

it('a program’s call hands `NODE_V8_COVERAGE` down, but to a child given one, `undefined` too', () => {
  const inherited = { NODE_V8_COVERAGE: '/cov' };
  const pairs = (env?: object) =>
    spawnOptions('node', [], { env: env as Record<string, string> }, inherited).envPairs;
  expect([
    pairs(),
    pairs({ A: 1 }),
    pairs({ NODE_V8_COVERAGE: undefined }),
    pairs({ NODE_V8_COVERAGE: '' }),
  ]).toEqual([
    ['NODE_V8_COVERAGE=/cov'],
    ['A=1', 'NODE_V8_COVERAGE=/cov'],
    [],
    ['NODE_V8_COVERAGE='],
  ]);
  // A shell between them, or the realm that serves a synchronous child, adds nothing.
  expect(snapshotChildEnvironment({ A: 1 }, inherited)).toEqual({ A: '1' });
});
