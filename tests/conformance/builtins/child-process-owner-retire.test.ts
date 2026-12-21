import { setImmediate as turn } from 'node:timers/promises';
import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import '../../../packages/runtime-js/src/builtins/index.ts';
import { installChildCommandExecutor } from '../../../packages/runtime-js/src/builtins/child_process-commands.ts';
import { spawn } from '../../../packages/runtime-js/src/builtins/child_process.ts';
import { resetSyncMirror } from '../../../packages/runtime-js/src/builtins/fs-sync-mirror.ts';
import { writeFileSync } from '../../../packages/runtime-js/src/builtins/fs.ts';
import {
  captureTimerBoundary,
  clearTimersSince,
  installTimerGlobals,
} from '../../../packages/runtime-js/src/builtins/timers.ts';
import { activeRefs } from '../../../packages/runtime-js/src/internal/event-loop-keepalive.ts';
import { createShellChildCommands } from '../../../packages/shell/src/child-commands.ts';

const original = {
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval,
  setImmediate,
  clearImmediate,
};
beforeAll(() => {
  installChildCommandExecutor(createShellChildCommands());
  installTimerGlobals();
});
afterEach(() => resetSyncMirror());
afterAll(() => {
  installChildCommandExecutor(null);
  Object.assign(globalThis, original);
});

it.each(['execFile', 'exec'])(
  '%s collector cannot outlive its parent at exit or before close',
  async (api) => {
    const refs = activeRefs();
    writeFileSync('/leaf.js', 'process.exit(0)');
    writeFileSync(
      '/middle.js',
      `
    const cp=require('child_process');
    const opts={timeout:60000,signal:new AbortController().signal};
    const c=process.argv[2]==='execFile'?cp.execFile('node',['/leaf.js'],opts):cp.exec('echo ok',opts);
    c.once('exit',()=>{
      if(process.argv[3]==='exit')process.exit(7);
      else queueMicrotask(()=>{
        try{process.exit(7)}catch(error){if(error.code!=='RIFTY_PROCESS_EXIT')throw error}
      });
    });
  `,
    );
    for (const phase of ['exit', 'between']) {
      const start = captureTimerBoundary();
      try {
        const middle = spawn('node', ['/middle.js', api, phase], { cwd: '/' });
        const code = await new Promise((resolve) => middle.once('close', resolve));
        await turn();
        expect.soft([code, activeRefs()], phase).toEqual([7, refs]);
      } finally {
        clearTimersSince(start);
      }
    }
  },
);
