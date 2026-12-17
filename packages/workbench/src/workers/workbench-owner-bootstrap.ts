/// <reference lib="webworker" />

import { registerNetBuiltins } from '@riftydev/net/register-builtins';
import { registerSqliteBuiltin } from '@riftydev/net/sqlite/register-builtins';
import { setProcessCwd } from '@riftydev/runtime-js/builtins/process';
import { claimOwnerPageSend } from './owner-page-ipc.ts';
import { runWorkbenchOwner } from './workbench-owner-runtime.ts';
import { assertSingleRuntimeRealm, installRuntimeGlobals } from './worker-runtime-globals.ts';

assertSingleRuntimeRealm();
registerNetBuiltins();
registerSqliteBuiltin();

const { onMessage } = installRuntimeGlobals();
const send = claimOwnerPageSend();
setProcessCwd('/');
await runWorkbenchOwner({ onMessage, send });
