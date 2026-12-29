/**
 * `node:test`, `node:test/reporters`, `node --test`: Node's own files, one file the first program that
 * asks reads (ADR-0640). The start bundle carries this: the parts no builtin gives, by reference; what
 * is done with them is in that file (`node-test.ts`).
 */
import {
  NotImplementedError,
  loadBuiltin,
  nodeInternals,
  primordials,
  resistingOnceOptions,
} from '@riftydev/io';
import { kIsNodeError } from '@riftydev/io/errors';
import { queueMicrotask } from '@riftydev/io/internal';
import { captureStackHook, installStackProjection } from '../../internal/error-stack-hook.ts';
import { groupHooks } from '../../internal/group-hooks.ts';
import {
  type NodeStartupOptions,
  nodeStartupOptions,
} from '../../internal/node-startup-options.ts';
import { rejectionIsLost } from '../../internal/realm-error-traps.ts';
import { isSandboxToolchainRealm } from '../../internal/sandbox-toolchain-realm.ts';
import { noCoiChildTransport } from '../../ipc/no-coi-child-transport.ts';
import type { ModuleLoader } from '../../module-loader/loader.ts';
import { asRunner } from '../../module-loader/main-routing.ts';
import { validatedPath } from '../fs-arguments.ts';
import { nodeAssertFile } from '../node-assert/index.ts';
import { importNodeMain, publishMainModule } from '../node-entry-main.ts';
import { newGlob } from '../node-glob/index.ts';
import { publicNodeProcess } from '../process-public.ts';
import { nodeTestOver } from './from-file.ts';
import type { NodeTest, TestHost } from './node-test.ts';

/** One runner per program: a shared realm runs several, each with its own root test. */
const runners = new WeakMap<NodeStartupOptions, NodeTest>();

/** A failure is not kept: the next `require` reads again. */
export function nodeTest(): NodeTest {
  const program = nodeStartupOptions();
  let runner = runners.get(program);
  if (runner === undefined) {
    runner = nodeTestOver({
      primordials,
      NotImplementedError,
      process: publicNodeProcess() as unknown as TestHost['process'],
      program,
      rejectionIsLost,
      loader: groupHooks.programLoader,
      importMain: (path) =>
        asRunner(
          () =>
            importNodeMain(groupHooks.programLoader as ModuleLoader, path, path, publishMainModule),
          // A promise given the namespace calls its `then` export, as Node's `import()`.
        ).then((box) => box.namespace),
      loadBuiltin,
      nodeInternals,
      nodeAssertFile,
      newGlob,
      kIsNodeError,
      resistingOnceOptions,
      validatedPath,
      captureStackHook,
      installStackProjection,
      queueMicrotask,
      here: new Error(),
      canStartProcesses: () => isSandboxToolchainRealm() && noCoiChildTransport(),
    });
    runners.set(program, runner);
  }
  return runner;
}

export const nodeTestAsked = (): boolean => runners.has(nodeStartupOptions());

/** The program ended in a realm that runs others: its global `mock` and mocked timers end with it. */
export const endNodeTest = (): void => runners.get(nodeStartupOptions())?.end();
