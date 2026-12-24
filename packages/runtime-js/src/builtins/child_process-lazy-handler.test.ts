/**
 * #26 PART B (perf) — the runtime-js `'execSync'` SAB handler is installed on
 * the FIRST require of `child_process`, not eagerly at module/startup load.
 *
 * Guard for the cold-start saving: requiring only the hot-core builtins must
 * not install the `execSync` handler (it pulls the kernel dispatcher + sync
 * mirror). Requiring `child_process` installs it, and the live handler still
 * services dispatch — proving install-on-first-require precedes any reachable
 * `execSync()` call (execSync is reachable ONLY via this module's exports).
 * What a call returns: the `sync-forms` and `binary-stdout-exec` parity cases.
 *
 * Test isolation: `loadBuiltin` caches factory results process-wide, so each
 * case re-registers the `child_process` factory (busting the cache) against a
 * freshly-cleared kernel dispatcher, then observes which methods install.
 */

import { loadBuiltin, registerBuiltin } from '@riftydev/io';
import { type SyncRpcHandler, clearKernelDispatcher } from '@riftydev/kernel';
import { getKernelHandlers } from '@riftydev/kernel/internal';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Importing the barrel registers every builtin factory as a side effect.
import './index.ts';
import { decodeSyncChildFrame } from '../ipc/sync-child-frame.ts';
import { childProcessBuiltins } from './groups/child-process.ts';
import { configureNodeEntryWorker, resetNodeEntryWorkerUrl } from './node-entry-url.ts';

/** Hot-core builtins that stay eager-static (the #26 gate); none install the
 * execSync handler. */
const HOT_CORE = ['path', 'util', 'events', 'buffer', 'process', 'stream', 'fs', 'os', 'crypto'];

/**
 * Wrap the realm's handler table's `register` so the test observes which
 * methods get installed without coupling to its private handler map. Returns the recorded
 * method set and a getter for the live `execSync` handler.
 */
function watchHandlers(): {
  installed: Set<string>;
  execSyncHandler: () => SyncRpcHandler | null;
} {
  const handlers = getKernelHandlers();
  const installed = new Set<string>();
  let execSyncHandler: SyncRpcHandler | null = null;
  const original = handlers.register.bind(handlers);
  handlers.register = ((method: string, handler: SyncRpcHandler, options?: object) => {
    installed.add(method);
    if (method === 'execSync') execSyncHandler = handler;
    original(method, handler, options);
  }) as typeof handlers.register;
  return { installed, execSyncHandler: () => execSyncHandler };
}

describe('#26 PART B — execSync handler installs on first child_process require', () => {
  beforeEach(() => {
    // Fresh dispatcher + un-cached factory so the lazy install is observable
    // regardless of test order (other suites may have required child_process).
    clearKernelDispatcher();
    registerBuiltin('child_process', childProcessBuiltins.builtins.child_process as never);
    configureNodeEntryWorker('/node.js', { RIFTY_KERNEL_WORKER_URL: '/kernel.js' });
  });
  afterEach(() => {
    clearKernelDispatcher();
    resetNodeEntryWorkerUrl();
  });

  it('does NOT install the execSync handler when only hot-core builtins are required', () => {
    const { installed } = watchHandlers();
    for (const name of HOT_CORE) {
      expect(loadBuiltin(name)).not.toBeNull();
    }
    expect(installed.has('execSync')).toBe(false);
  });

  it('installs the execSync handler on the first child_process require, and the live handler services dispatch', async () => {
    const { installed, execSyncHandler } = watchHandlers();

    // Before requiring child_process the handler is absent on the fresh dispatcher.
    expect(installed.has('execSync')).toBe(false);

    const cp = loadBuiltin('child_process');
    expect(cp).not.toBeNull();
    expect(typeof (cp as Record<string, unknown>).execSync).toBe('function');

    // First require installed the execSync handler.
    expect(installed.has('execSync')).toBe(true);
    const handler = execSyncHandler();
    expect(handler).not.toBeNull();

    // The live handler answers (no executor here: the machine has `node`, `ps`, `kill` only).
    const reply = await (handler as SyncRpcHandler)(
      { file: 'ls', args: [], cwd: '/', env: {}, output: ['pipe', 'pipe'] },
      { callerPid: 1 },
    );
    expect(decodeSyncChildFrame(reply).end).toEqual({
      pid: 0,
      status: null,
      signal: null,
      error: 'ENOENT',
    });
  });

  it('does not re-run the factory on a second cached require', () => {
    expect(loadBuiltin('child_process')).not.toBeNull();

    // loadBuiltin caches the factory result, so a second require runs neither the
    // factory nor the install — observe that no further register fires.
    const after = watchHandlers();
    expect(loadBuiltin('child_process')).not.toBeNull();
    expect(after.installed.has('execSync')).toBe(false);
  });
});
