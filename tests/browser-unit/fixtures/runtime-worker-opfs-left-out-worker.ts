/// <reference lib="webworker" />
/** A generic runtime Worker whose starter leaves OPFS out: `startRuntimeWorker(undefined)`, no storage options. */
import { registerBuiltins } from '../../../packages/io/src/index.ts';
import { nodeFetch } from '../../../packages/runtime-js/src/builtins/fetch/install.ts';
import { baseBuiltins } from '../../../packages/runtime-js/src/builtins/groups/base.ts';
import { webStreamsBuiltins } from '../../../packages/runtime-js/src/builtins/groups/web-streams.ts';
import { startRuntimeWorker } from '../../../packages/runtime-js/src/runtime-worker.ts';

declare const self: DedicatedWorkerGlobalScope;

// Node's fetch takes Node's web streams, which base carried until they became a group.
registerBuiltins([baseBuiltins, webStreamsBuiltins]);
void startRuntimeWorker(undefined, nodeFetch).storage.then((storage) =>
  self.postMessage({ type: 'left-out-storage', storage }),
);
