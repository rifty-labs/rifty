/// <reference lib="webworker" />

import { createPortTable, registerBuiltins } from '@riftydev/io';
import { globalProcessManager } from '@riftydev/kernel';
import { netBuiltins } from '@riftydev/net/internal/builtins';
import { sqliteBuiltins } from '@riftydev/net/internal/sqlite-builtins';
import { setProcessCwd } from '@riftydev/runtime-js/builtins/process';
import { markHostlessRealm } from '@riftydev/vfs/internal';
import { claimOwnerPageSend } from './owner-page-ipc.ts';
import { runWorkbenchOwner } from './workbench-owner-runtime.ts';
import { assertSingleRuntimeRealm, installRuntimeGlobals } from './worker-runtime-globals.ts';

// No program runs here (a loader refuses to start) and its errors leave as fields: no frames.
markHostlessRealm();
assertSingleRuntimeRealm();
// The rest came with this realm's kernel worker entry.
registerBuiltins([netBuiltins, sqliteBuiltins]);

createPortTable();

// A lock or pidfile the project kept from an earlier session names no process of this one.
globalProcessManager.startPidsAt(Date.now());

const { onMessage } = installRuntimeGlobals();
const send = claimOwnerPageSend();
setProcessCwd('/');
await runWorkbenchOwner({ onMessage, send });
