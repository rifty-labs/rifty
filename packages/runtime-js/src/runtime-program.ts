/// <reference lib="webworker" />
/**
 * What a runtime Worker needs to run a program, beside its storage: Node's globals, the module
 * loader, the REPL, the global console. The generic worker takes it at start; the no-COI owner
 * after opening.
 */
import { browserGlobals, installAbortSignalPatch } from '@riftydev/io';
import { asyncContext, startCpuTime } from '@riftydev/io/internal';
import { isGuestDead } from '@riftydev/kernel/internal';
import { syncMirror } from '@riftydev/vfs/internal';
import { installAbortSignalTimeout } from './builtins/abort-signal-timeout.ts';
import { Buffer } from './builtins/buffer.ts';
import type { NodeFetch } from './builtins/fetch-globals.ts';
import { sameRealmCallbacks } from './builtins/process-bootstrap-identity.ts';
import {
  installProcessGlobals,
  resetNodeProcessExit,
  riftyProcess,
  setProcessCwd,
  writeProcessStdin,
} from './builtins/process.ts';
import { installTimerGlobals } from './builtins/timers.ts';
import { installWebGlobals } from './builtins/web-globals.ts';
import { installCloneAdmission } from './internal/clone-admission.ts';
import { installRealmStackHook } from './internal/error-stack-hook.ts';
import { installMessagePortReference } from './internal/message-port-ref.ts';
import { installSymbolDisposePolyfill } from './internal/symbol-dispose-polyfill.ts';
import { setRuntimeWorkerModuleInvalidation } from './internal/worker-fs-composition.ts';
import { publishRuntimeGlobal } from './internal/worker-globals.ts';
import { createModuleLoader } from './module-loader/loader.ts';
import { installRealmFunction } from './module-loader/realm-function.ts';
import type { EvalRequest, EvalResult, WorkerMessage } from './protocol.ts';
import { installConsole } from './repl/console.ts';
import { evalInRepl } from './repl/eval.ts';
import { inspect } from './repl/inspect.ts';
import { captureNotImplemented, snapshotTelemetry } from './telemetry/divergence-sink.ts';

/** A program realm: its loader, its REPL, its stdin. */
export interface RuntimeProgram {
  invalidate(): void;
  evaluate(request: EvalRequest, post: (message: WorkerMessage) => void): Promise<EvalResult>;
  writeStdin(data: string | Uint8Array): void;
  telemetry(): ReturnType<typeof snapshotTelemetry>;
}

/**
 * Node's globals, once per realm. Every module of the realm is evaluated first: some keep the
 * host's timers and fetch from their load. `fetch`: Node's or its absence, the entry's (ADR-0622).
 */
export function installRuntimeGlobals(fetch: NodeFetch): void {
  installRealmStackHook();
  installSymbolDisposePolyfill();
  installProcessGlobals();
  installTimerGlobals();
  installWebGlobals(fetch);
  installAbortSignalPatch();
  installAbortSignalTimeout();
  // Record closed/moved ports before web stream transfer admission, as in Node workers.
  installMessagePortReference(sameRealmCallbacks);
  installCloneAdmission();
  (globalThis as unknown as { Buffer: typeof Buffer }).Buffer = Buffer;
}

/** The loader over the realm's composed tree (ADR-0014, ADR-0037, ADR-0072); after storage. */
export function createRuntimeProgram(): RuntimeProgram {
  resetNodeProcessExit(riftyProcess, true);
  // `node:fs` reads `syncMirror()` live and the loader captures the same instance, so both see
  // the one OPFS (or memory) tree for this realm.
  // The names stay here (ADR-0675 §6); the no-COI owner has taken them (ADR-0703).
  installRealmFunction();
  const loader = createModuleLoader(syncMirror(), { cwd: '/' });
  setRuntimeWorkerModuleInvalidation(() => loader.invalidate());

  // Also `require` and `__riftyImport` of the global, for Node-style REPL ergonomics (M2 e2e).
  const replRequire = (specifier: string): unknown => loader.require(specifier, '/__repl__.js');
  const replImport = (specifier: string): Promise<unknown> =>
    loader.import(specifier, '/__repl__.js');
  publishRuntimeGlobal('require', replRequire);
  publishRuntimeGlobal('import', replImport);
  (globalThis as unknown as { require: typeof replRequire }).require = replRequire;
  (globalThis as unknown as { __riftyImport: typeof replImport }).__riftyImport = replImport;

  // Node's global console over the realm's stdout/stderr messages: what runs a program, which
  // ready never waits for (ADR-0620), installs it before the program's first line.
  const { postMessage: post } = browserGlobals() as unknown as {
    postMessage(message: WorkerMessage): void;
  };
  const print = (type: 'stdout' | 'stderr') => (chunk: string) => {
    if (!isGuestDead()) post({ type, chunk });
  };
  installConsole({ stdout: print('stdout'), stderr: print('stderr') });

  return {
    invalidate: () => loader.invalidate(),
    evaluate: (request, post) => {
      loader.resolver.forgetProgram();
      return evaluate(request, post);
    },
    writeStdin: writeProcessStdin,
    telemetry: snapshotTelemetry,
  };
}

/** No-COI: this realm goes with the command that runs now (`no-coi-project-command.ts`, `live`). */
function realmEnds(): Error {
  return Object.assign(
    new Error(
      'runtime.eval: a program of the running command ended (an uncaught error or an exit) with code this Worker cannot stop, so the Worker is being replaced. Evaluate again once the command has settled',
    ),
    { name: 'SandboxWorkerReplacedError' },
  );
}

async function evaluate(
  req: EvalRequest,
  post: (message: WorkerMessage) => void,
): Promise<EvalResult> {
  // ADR-0019 — seed the per-Worker cwd cell from the host's eval `cwd` snapshot
  // (kernel's ProcessRecord.cwd) before running user code. `setProcessCwd`
  // bypasses VFS validation: the host is trusted to pass an already-resolved path.
  if (req.cwd !== undefined) {
    setProcessCwd(req.cwd);
  }
  startCpuTime();
  asyncContext.evals = true;
  try {
    const value = await evalInRepl(req.code);
    if (value !== undefined) {
      // Node's REPL writer: the defaults and a Proxy as it is.
      const text = inspect(value, { ...inspect.defaultOptions, showProxy: true });
      post({ type: 'stdout', chunk: `${text}\n` });
    }
    return { id: req.id, ok: true, value: undefined };
  } catch (thrown) {
    // One begun before the death meets it at its next effect.
    const err = isGuestDead() ? realmEnds() : thrown;
    // Boundary telemetry (T15): a NotImplementedError surfacing here is a real
    // capability gap — record it (matched by name; io + vfs both define the class).
    captureNotImplemented(err);
    if (err instanceof Error) {
      post({ type: 'stderr', chunk: `${err.stack ?? `${err.name}: ${err.message}`}\n` });
      return {
        id: req.id,
        ok: false,
        error: { name: err.name, message: err.message, stack: err.stack ?? '' },
      };
    }
    const message = String(err);
    post({ type: 'stderr', chunk: `${message}\n` });
    return { id: req.id, ok: false, error: { name: 'Error', message } };
  }
}
