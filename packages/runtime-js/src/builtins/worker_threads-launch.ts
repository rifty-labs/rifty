/**
 * `new Worker(file, options)` startup options, decided at construction before
 * any thread id or hold exists (ADR-0449 §1–§3, §6).
 */

import { NotImplementedError } from '@riftydev/io';
import { getKernelWorkerUrl, isSabIpcSupported } from '@riftydev/kernel';
import {
  nodeOptionGap,
  parseNodeCommandLine,
  parseWorkerExecArgv,
  parseWorkerNodeOptions,
} from '../internal/node-command-line.ts';
import { invalidArgType } from '../internal/node-received.ts';
import { nodeStartupOptions, tellUndelivered } from '../internal/node-startup-options.ts';
import { isSandboxToolchainRealm } from '../internal/sandbox-toolchain-realm.ts';
import {
  getConfiguredNodeEntryWorkerUrl,
  readNodeEntryBootstrapIfPresent,
} from './node-entry-runtime-config.ts';
import { publicNodeProcess } from './process-public.ts';

export interface WorkerLaunchOptions {
  readonly execArgv?: unknown;
  readonly env?: Readonly<Record<string, string | undefined>> | null;
  readonly stdin?: unknown;
  readonly stdout?: unknown;
  readonly stderr?: unknown;
}

export interface WorkerLaunch {
  /** A Worker realm of its own, the kernel's or a no-COI owner's; otherwise the same-realm fallback. */
  readonly kernelBacked: boolean;
  /** The worker's exact `process.execArgv`. */
  readonly execArgv: readonly string[];
  readonly capture: { readonly stdout: boolean; readonly stderr: boolean };
}

function invalidOptions(fault: string): Error {
  return Object.assign(new Error(`Initiated Worker with invalid ${fault}`), {
    code: 'ERR_WORKER_INVALID_EXEC_ARGV',
  });
}

export function resolveWorkerLaunch(options: WorkerLaunchOptions): WorkerLaunch {
  const explicit = options.execArgv;
  if (explicit && !Array.isArray(explicit)) {
    throw invalidArgType('"options.execArgv" property', 'an instance of Array', explicit);
  }
  // Falsy inherits the parent thread's launch tokens, never its public array; its own are
  // coerced and read as Node's, options of the whole process being faults.
  const parent = publicNodeProcess() as {
    readonly env: Record<string, string | undefined>;
    readonly stderr: { write(text: string): unknown };
  };
  let execArgv =
    readNodeEntryBootstrapIfPresent()?.launch.execArgv ?? nodeStartupOptions().execArgv;
  if (explicit) {
    const parsed = parseWorkerExecArgv((explicit as readonly unknown[]).map(String));
    if (parsed.error !== null) throw invalidOptions(`execArgv flags: ${parsed.error}`);
    if (parsed.gap !== null) throw nodeOptionGap(parsed.gap);
    execArgv = parsed.execArgv;
  }
  const nodeOptions = (options.env ?? parent.env).NODE_OPTIONS;
  if (nodeOptions && nodeOptions !== parent.env.NODE_OPTIONS) {
    const { error, gap } = parseWorkerNodeOptions(`${nodeOptions}`);
    if (error !== null) throw invalidOptions(`NODE_OPTIONS env variable: ${error}`);
    if (gap !== null) throw nodeOptionGap(gap);
  }
  if (options.stdin) {
    throw new NotImplementedError(
      'worker_threads.Worker.stdin',
      'a parent-to-worker stdin stream is not carried',
    );
  }
  const kernelBacked =
    isSandboxToolchainRealm() ||
    (isSabIpcSupported() &&
      getKernelWorkerUrl() !== null &&
      getConfiguredNodeEntryWorkerUrl() !== null);
  if (!kernelBacked && execArgv.length > 0) {
    throw new NotImplementedError(
      'worker_threads.Worker.execArgv.same-realm',
      'a same-realm Worker runs in its parent realm and cannot start with its own options',
    );
  }
  if (!kernelBacked && (options.stdout || options.stderr)) throw sameRealmStdio();
  // Read as the Worker will read it at its start, where it tells nothing itself.
  const { undelivered } = parseNodeCommandLine(execArgv, nodeOptions && `${nodeOptions}`);
  tellUndelivered(undelivered, (text) => parent.stderr.write(text));
  return {
    kernelBacked,
    execArgv,
    capture: { stdout: Boolean(options.stdout), stderr: Boolean(options.stderr) },
  };
}

/** A same-realm Worker's output already shares the parent's process streams. */
export function sameRealmStdio(): NotImplementedError {
  return new NotImplementedError(
    'worker_threads.Worker.stdio.same-realm',
    "a same-realm Worker's output shares the parent streams",
  );
}
