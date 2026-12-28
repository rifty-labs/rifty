import type { ParityCase } from '../../src/types.ts';

// A command line's waits and turns go by no clock of the program that ran it: a sleep ends, and an
// endless loop is still killed. A script in this realm has a `process.hrtime` for its console.
export default {
  stdin: [],
  patchesSharedRealm: true,
  setup: { files: { 'project/child.js': "console.time('a'); console.timeEnd('a');" } },
  cwd: '/project',
  code: `
    const { exec, execFile } = require('node:child_process');
    const { setTimeout } = globalThis;
    const { now } = performance;
    const { now: dateNow } = Date;
    const fs = require('node:fs');
    for (const who of ['AUTHOR', 'COMMITTER']) Object.assign(process.env, { ['GIT_' + who + '_NAME']: 'a', ['GIT_' + who + '_EMAIL']: 'a@b.c' });
    globalThis.setTimeout = () => ({ unref() {} });
    performance.now = () => 0;
    exec('sleep 0.01 && echo slept', { timeout: 5000 }, (error, out) => {
      console.log(error?.signal, out.trim());
      exec('while :; do :; done', { timeout: 300 }, (error) => {
        console.log('an endless loop', error?.signal);
        performance.now = Date.now = () => { throw new Error('the fake clock'); };
        exec('timeout 0.05 sleep 3', (error) => {
          console.log('timeout', error?.code);
          fs.writeFileSync('old', '');
          fs.utimesSync('old', 1, 1);
          globalThis.setTimeout = performance.now;
          const line = 'touch old new && find . -name "[on]*" -mmin -5 | sort | xargs echo;' +
            ' git init -q . && git add new && git commit -q -m one && test $(git log -1 --format=%ct) -gt 1700000000 && echo the commit is of today;' +
            ' git log -1 --format=%cr | sed "s/.* seconds* ago/seconds ago/"';
          exec(line, (error, out) => {
            console.log(error?.message, out);
            globalThis.setTimeout = setTimeout;
            performance.now = now;
            Date.now = dateNow;
            execFile(process.execPath, ['child.js'], (error, out) =>
              console.log(error?.code, out.replace(/[\\d.]+m?s/, 'time').trim()));
          });
        });
      });
    });
  `,
} satisfies ParityCase;
