import { isDeepStrictEqual } from 'node:util';
import { isStackProjectionOf } from '../../../packages/runtime-js/src/internal/error-stack-hook.ts';
import { diff, normalise } from './diff.ts';
import { runInNode } from './run-in-node.ts';
import { runInRifty } from './run-in-rifty.ts';
import type { CaseRun, ParityCase } from './types.ts';

const globals = [
  'Uint8Array',
  'DataView',
  'ArrayBuffer',
  'Promise',
  'JSON',
  'console',
  'process',
  'Buffer',
] as const;

const { prepareStackTrace } = Error;

/** The realm's own hook, or the runtime's stand-in for it: the first module a case loads installs one. */
function keepsStackHook(): boolean {
  const slot = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace');
  return slot?.value === prepareStackTrace || isStackProjectionOf(slot, prepareStackTrace);
}

// Check the runner between cases, after harness cleanup. A first leaking case can
// mask every subsequent one (same-realm children install the nextTick patch once).
function sharedIntrinsics() {
  const descriptor = Object.getOwnPropertyDescriptor;
  // A descriptor bag's own Symbol.toStringTag breaks deep equality even on a clean realm.
  const members = (obj: object) =>
    new Map(Reflect.ownKeys(obj).map((k) => [k, descriptor(obj, k)]));
  return {
    globals: globals.map((key) => descriptor(globalThis, key)),
    typedArray: members(Object.getPrototypeOf(Uint8Array.prototype)),
    uint8: members(Uint8Array.prototype),
    promise: members(Promise.prototype),
    regexp: members(RegExp.prototype),
    string: members(String.prototype),
    json: members(JSON),
    defineProperty: descriptor(Object, 'defineProperty'),
    error: { ...Object.getOwnPropertyDescriptors(Error), prepareStackTrace: keepsStackHook() },
    console: ['log', 'info', 'debug', 'warn', 'error'].map((key) => descriptor(console, key)),
  };
}

// A case may replace `navigator`.
const { locks } = navigator;

const fatal = ['uncaughtException', 'unhandledRejection'] as const;

/** Takes off what a case put on the runner's own process: left there, it hides the errors after it. */
function fatalListeners(): () => void {
  const host = process;
  const before = fatal.map((event) => host.rawListeners(event));
  return () => {
    for (const [index, event] of fatal.entries())
      for (const listener of host.rawListeners(event))
        if (!before[index]?.includes(listener)) host.off(event, listener as () => void);
  };
}

/**
 * Node 24.16 keeps an aborted request in the queue until its lock goes, and each thread with a request
 * there wakes the others: two spin, a third stops this one for seconds. The case that hangs is a later one.
 */
async function waitingLock(): Promise<string | undefined> {
  const [waiting] = (await locks.query()).pending ?? [];
  return waiting && `a request that waits for the lock ${waiting.name}`;
}

export async function runCase(file: string, testCase: ParityCase): Promise<CaseRun> {
  // Node's Buffer and process setters change the value behind an unchanged descriptor.
  const identities = globals.map((key) => globalThis[key]);
  const before = sharedIntrinsics();
  const dropListeners = fatalListeners();
  const result = await compare(file, testCase);
  dropListeners();
  const changed =
    globals.find((key, index) => globalThis[key] !== identities[index]) ?? (await waitingLock());
  if (changed || !isDeepStrictEqual(before, sharedIntrinsics())) {
    const detail = result.error ?? result.diff;
    throw new Error(
      `${file} leaked ${changed ?? 'a shared intrinsic'}. Check patchesSharedRealm.${detail ? `\n${detail}` : ''}`,
    );
  }
  return result;
}

// A failed oracle can settle while rifty still owns the console. Both runs must release
// their resources before checking the realm or starting the next case.
async function runConcurrent(testCase: ParityCase): Promise<[string, string]> {
  const [node, rifty] = await Promise.allSettled([runInNode(testCase), runInRifty(testCase)]);
  if (node.status === 'rejected' && rifty.status === 'rejected') {
    throw new AggregateError(
      [node.reason, rifty.reason],
      `Node: ${node.reason}\nrifty: ${rifty.reason}`,
    );
  }
  if (node.status === 'rejected') throw node.reason;
  if (rifty.status === 'rejected') throw rifty.reason;
  return [node.value, rifty.value];
}

async function compare(file: string, testCase: ParityCase): Promise<CaseRun> {
  try {
    // These modes temporarily install an isolated rifty NodeProcess on the
    // shared harness global (or patch its intrinsics: `patchesSharedRealm`).
    // Run the native oracle first so it can never observe the replacement
    // while selecting/spawning or reading the real Node process.
    const installsProcess =
      testCase.patchesSharedRealm === true ||
      testCase.kind === 'worker-env' ||
      testCase.kind === 'child-worker' ||
      testCase.kind === 'tty-resize' ||
      testCase.kind === 'tty-keys' ||
      testCase.kind === 'node-cli-eval' ||
      testCase.stdin !== undefined;
    const [nodeOut, riftyOut] = installsProcess
      ? [await runInNode(testCase), await runInRifty(testCase)]
      : await runConcurrent(testCase);
    const a = normalise(testCase.nodeDeclared?.(nodeOut) ?? nodeOut);
    const b = normalise(riftyOut);
    let match = a === b;
    if (match && testCase.expected !== undefined) {
      if (testCase.expected instanceof RegExp) match = testCase.expected.test(a);
      else match = a === normalise(testCase.expected);
    }
    return {
      file,
      nodeStdout: a,
      riftyStdout: b,
      match,
      declared: testCase.nodeDeclared !== undefined,
      diff: match ? undefined : diff(a, b),
    };
  } catch (e) {
    return {
      file,
      nodeStdout: '',
      riftyStdout: '',
      match: false,
      error: e instanceof Error ? `${e.name}: ${e.message}` : String(e),
    };
  }
}
