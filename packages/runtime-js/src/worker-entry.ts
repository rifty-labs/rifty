/// <reference lib="webworker" />
import { registerBuiltins } from '@riftydev/io';
import { opfsStorage } from '@riftydev/vfs/internal/opfs';
import { nodeFetch } from './builtins/fetch/install.ts';
import { baseBuiltins } from './builtins/groups/base.ts';
import { childProcessBuiltins } from './builtins/groups/child-process.ts';
import { nodeTestBuiltins } from './builtins/groups/node-test.ts';
import { readlineBuiltins } from './builtins/groups/readline.ts';
import { vmBuiltins } from './builtins/groups/vm.ts';
import { wasiBuiltins } from './builtins/groups/wasi.ts';
import { webStreamsBuiltins } from './builtins/groups/web-streams.ts';
import { workerThreadsBuiltins } from './builtins/groups/worker-threads.ts';
import { zlibBuiltins } from './builtins/groups/zlib.ts';
import { startRuntimeWorker } from './runtime-worker.ts';

registerBuiltins([
  baseBuiltins,
  childProcessBuiltins,
  workerThreadsBuiltins,
  readlineBuiltins,
  webStreamsBuiltins,
  vmBuiltins,
  wasiBuiltins,
  zlibBuiltins,
  nodeTestBuiltins,
]);

export const {
  backend: runtimeWorkerBackend,
  storage: runtimeWorkerStorage,
  host: runtimeWorkerHost,
} = startRuntimeWorker(opfsStorage, nodeFetch);
