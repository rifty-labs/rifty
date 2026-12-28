import type { ParityCase } from '../../src/types.ts';

// A command line's waits and turns go by no clock of the program that ran it: a sleep ends, and an
// endless loop is still killed. A script in this realm has a `process.hrtime` for its console.
export default {
  stdin: [],
  patchesSharedRealm: true,
  setup: { files: { 'child.js': "console.time('a'); console.timeEnd('a');" } },
  code: `
    const { exec, execFile } = require('node:child_process');
    const { setTimeout } = globalThis;
    const { now } = performance;
    globalThis.setTimeout = () => ({ unref() {} });
    performance.now = () => 0;
    exec('sleep 0.01 && echo slept', { timeout: 5000 }, (error, out) => {
      console.log(error?.signal, out.trim());
      exec('while :; do :; done', { timeout: 300 }, (error) => {
        console.log('an endless loop', error?.signal);
        globalThis.setTimeout = setTimeout;
        performance.now = now;
        execFile(process.execPath, ['child.js'], (error, out) =>
          console.log(error?.code, out.replace(/[\\d.]+m?s/, 'time').trim()));
      });
    });
  `,
} satisfies ParityCase;
