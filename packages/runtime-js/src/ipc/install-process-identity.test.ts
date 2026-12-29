/**
 * Regression: spawned-child process was missing Node identity fields (versions/platform/…).
 * cowsay → yargs reads `process.versions.electron` → TypeError if versions=undefined.
 * (ADR-0150: supervised child worker running a foreground CLI)
 */
import { type KernelProcessSpec, publishKernelEntryBootstrap } from '@riftydev/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import { NODE_ENTRY_BOOTSTRAP_PROTOCOL } from '../builtins/node-entry-runtime-config.ts';
import { installNodeProcessShim } from './install-process.ts';
import { read } from './test-fixtures/process-channel.ts';

// The live Node's: `installNodeProcessShim()` replaces `globalThis.process`, so expectations read this.
const originalProcess = process;

function spec(
  ipcPort?: MessagePort,
  argv: readonly string[] = ['node', '/entry.js'],
): KernelProcessSpec {
  const stdout = new MessageChannel();
  const stderr = new MessageChannel();
  const stdin = new MessageChannel();
  const ipc = new MessageChannel();
  return {
    pid: 2,
    ppid: 1,
    argv: [...argv],
    env: {},
    cwd: '/workspace',
    stdio: {
      stdout: { write: (bytes) => stdout.port1.postMessage(bytes) },
      stderr: { write: (bytes) => stderr.port1.postMessage(bytes) },
      stdin: stdin.port1,
      ipc: ipcPort ?? ipc.port1,
    },
  };
}

afterEach(() => {
  publishKernelEntryBootstrap(null);
  Object.defineProperty(globalThis, 'process', {
    value: originalProcess,
    writable: true,
    configurable: true,
  });
});

describe('installNodeProcessShim identity fields (ADR-0150: supervised child worker)', () => {
  it('exposes versions object so process.versions.electron is defined-access-safe', () => {
    const proc = installNodeProcessShim(spec());
    // Exact cowsay/yargs trigger: reading .electron on undefined versions → TypeError
    expect(proc.versions).toBeDefined();
    expect(Object.hasOwn(proc.versions, 'node')).toBe(true);
    expect(proc.versions.node).toBe(originalProcess.versions.node);
    expect(proc.versions.zlib).toBe(originalProcess.versions.zlib);
    // Read from the built wasm: the oracle's own OpenSSL.
    expect(proc.versions.openssl).toBe(originalProcess.versions.openssl);
    expect(Object.keys(proc.versions)).toStrictEqual([
      'node',
      'modules',
      'v8',
      'zlib',
      'openssl',
      'rifty',
    ]);
    expect(proc.versions.electron).toBeUndefined();
  });

  it('exposes all Node identity fields', () => {
    const proc = installNodeProcessShim(spec());
    expect(proc.version).toBe(originalProcess.version);
    expect(proc.platform).toBe('rifty');
    expect(proc.arch).toBe('wasm32');
    expect(proc.argv0).toBe('node');
    expect(proc.execPath).toBe('/usr/local/bin/node');
    expect(proc.title).toBe('node');
  });

  it('advertises synchronous require(ESM) and type stripping on an isolated plain features object', () => {
    const first = installNodeProcessShim(spec());
    const second = installNodeProcessShim(spec());

    expect(first.features).toStrictEqual({ require_module: true, typescript: 'strip' });
    expect(Object.getPrototypeOf(first.features)).toBe(Object.prototype);
    expect(first.features).not.toBe(second.features);
  });

  it('gives each process its own mutable execArgv array', () => {
    const first = installNodeProcessShim(spec()) as ReturnType<typeof installNodeProcessShim> & {
      execArgv: string[];
    };
    const second = installNodeProcessShim(spec()) as ReturnType<typeof installNodeProcessShim> & {
      execArgv: string[];
    };

    expect(first.execArgv).toEqual([]);
    expect(second.execArgv).toEqual([]);

    first.execArgv.push('--trace-warnings');

    expect(first.execArgv).toEqual(['--trace-warnings']);
    expect(second.execArgv).toEqual([]);
  });

  it('copies the exact eval execArgv from the node-entry launch', () => {
    const source = "require('./package.json').name";
    const originalExecArgv = ['--print', source];
    publishKernelEntryBootstrap({
      protocol: NODE_ENTRY_BOOTSTRAP_PROTOCOL,
      payload: {
        hostRuntime: { RIFTY_KERNEL_WORKER_URL: 'https://host.test/kernel.js' },
        launch: {
          kind: 'eval',
          source,
          print: true,
          execArgv: originalExecArgv,
          remoteFs: true,
        },
      },
    });

    const proc = installNodeProcessShim(spec()) as ReturnType<typeof installNodeProcessShim> & {
      execArgv: string[];
    };
    proc.execArgv.push('--trace-warnings');

    expect(proc.execArgv).toEqual(['--print', source, '--trace-warnings']);
    expect(originalExecArgv).toEqual(['--print', source]);
  });

  // Fault class: lossy-aggregate. Falsy filtering must not collapse an
  // explicitly empty source into the absent-source process identity.
  it.each([
    { option: '-e', print: false },
    { option: '--eval', print: false },
    { option: '-pe', print: true },
  ] as const)(
    'keeps the separated empty $option source in execArgv during process adoption',
    ({ option, print }) => {
      publishKernelEntryBootstrap({
        protocol: NODE_ENTRY_BOOTSTRAP_PROTOCOL,
        payload: {
          hostRuntime: { RIFTY_KERNEL_WORKER_URL: 'https://host.test/kernel.js' },
          launch: {
            kind: 'eval',
            source: '',
            print,
            execArgv: [option, ''],
            remoteFs: true,
          },
        },
      });

      const proc = installNodeProcessShim(spec(undefined, ['/usr/local/bin/node'])) as ReturnType<
        typeof installNodeProcessShim
      > & {
        execArgv: string[];
      };

      expect(proc.execArgv).toEqual([option, '']);
      expect(proc.argv).toEqual(['/usr/local/bin/node']);
    },
  );

  it.each(['-p', '--print', '--print=ignored'] as const)(
    'keeps the separated empty token after %s in argv during process adoption',
    (option) => {
      publishKernelEntryBootstrap({
        protocol: NODE_ENTRY_BOOTSTRAP_PROTOCOL,
        payload: {
          hostRuntime: { RIFTY_KERNEL_WORKER_URL: 'https://host.test/kernel.js' },
          launch: {
            kind: 'eval',
            source: '',
            print: true,
            execArgv: [option],
            remoteFs: true,
          },
        },
      });

      const proc = installNodeProcessShim(
        spec(undefined, ['/usr/local/bin/node', '']),
      ) as ReturnType<typeof installNodeProcessShim> & {
        execArgv: string[];
      };

      expect(proc.execArgv).toEqual([option]);
      expect(proc.argv).toEqual(['/usr/local/bin/node', '']);
    },
  );

  it('adopts eval terminal shape while keeping the physical process lane private', async () => {
    // Fault class: sibling-drift. Eval is a foreground launch at both process
    // consumers: terminal adoption and the private/public IPC discriminator.
    const control = new MessageChannel();
    publishKernelEntryBootstrap({
      protocol: NODE_ENTRY_BOOTSTRAP_PROTOCOL,
      payload: {
        hostRuntime: { RIFTY_KERNEL_WORKER_URL: 'https://host.test/kernel.js' },
        launch: {
          kind: 'eval',
          source: 'undefined',
          print: false,
          execArgv: ['-e', 'undefined'],
          remoteFs: true,
          terminal: {
            stdinIsTTY: false,
            stdoutIsTTY: true,
            stderrIsTTY: true,
            cols: 101,
            rows: 37,
          },
        },
      },
    });

    const proc = installNodeProcessShim(spec(control.port1));

    expect(proc.stdin).toMatchObject({ fd: 0, isTTY: false });
    expect(proc.stdout).toMatchObject({ fd: 1, isTTY: true, columns: 101, rows: 37 });
    expect(proc.stderr).toMatchObject({ fd: 2, isTTY: true, columns: 101, rows: 37 });
    expect(proc.send).toBeUndefined();
    expect(proc.disconnect).toBeUndefined();
    expect(proc.channel).toBeUndefined();
    expect(proc.connected).toBeUndefined();

    control.port2.postMessage({ kind: 'ipc:tty-resize', cols: 132, rows: 44 });
    await read(control);

    expect(proc.stdout).toMatchObject({ isTTY: true, columns: 132, rows: 44 });
    expect(proc.stderr).toMatchObject({ isTTY: true, columns: 132, rows: 44 });
  });

  it('exposes the exact isolated release identity of the live Node (ADR-0345)', () => {
    const first = installNodeProcessShim(spec());
    const second = installNodeProcessShim(spec());
    // The parity oracle: the Node this suite runs on.
    const expected = { ...originalProcess.release };

    expect(first.release).toStrictEqual(expected);
    expect(first.release).not.toBe(second.release);
    expect(Reflect.ownKeys(first.release)).toStrictEqual(Reflect.ownKeys(originalProcess.release));
    expect(Object.getPrototypeOf(first.release)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(first, 'release')).toStrictEqual({
      value: first.release,
      writable: false,
      enumerable: true,
      configurable: true,
    });
    for (const [key, value] of Object.entries(expected)) {
      expect(Object.getOwnPropertyDescriptor(first.release, key)).toStrictEqual({
        value,
        writable: false,
        enumerable: true,
        configurable: true,
      });
    }
    expect(Object.isExtensible(first.release)).toBe(true);
    expect(Object.isFrozen(first.release)).toBe(false);
    expect(Reflect.deleteProperty(first.release, 'name')).toBe(true);
    expect(second.release).toStrictEqual(expected);
  });
});
