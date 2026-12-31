import type { ParityCase } from '../../src/types.ts';

/**
 * A program starts bash with `SHELLOPTS`/`BASHOPTS` in its `env`: bash turns them on, exports them as
 * it keeps them, and a `-` after `--` is its command. `noclobber` (rifty refuses it, as `set -C`):
 * the file and status only, the words differ. Stdin is no socket and no `SSH_CLIENT` is set: bash
 * reads no `/etc/bash.bashrc` or `~/.bashrc` (bash(1) INVOCATION, rshd/sshd), as rifty's.
 */
export default {
  code: `
const cp = require('node:child_process');
const fs = require('node:fs');
const run = (argv, extra, words = true) => new Promise((resolve) => {
  fs.writeFileSync('report.txt', 'old\\n');
  const env = { PATH: process.env.PATH, ...extra };
  const child = cp.spawn('bash', argv, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (status) => {
    const report = fs.readFileSync('report.txt', 'utf8');
    console.log(JSON.stringify([argv, extra, status, words ? [out, err] : !!err, report]));
    resolve();
  });
});
(async () => {
  await run(['-c', 'echo new > report.txt'], { SHELLOPTS: 'noclobber' }, false);
  await run(['-c', 'echo new > report.txt'], { SHELLOPTS: 'pipefail:noclobber' }, false);
  await run(['-c', 'false | true; echo $?'], { SHELLOPTS: 'pipefail' });
  await run(['-c', 'false; echo published > report.txt'], { SHELLOPTS: 'errexit' });
  await run(['-c', 'echo "<$u>" > report.txt'], { SHELLOPTS: 'bogus:nounset' });
  await run(['-c', 'echo *.none'], { BASHOPTS: 'bogus:cmdhist' });
  // What an interactive bash exports.
  await run(['-c', 'echo new > report.txt; bash -c "false | true; echo \\\\$?"; env | grep ^SHELLOPTS='], {
    SHELLOPTS: 'braceexpand:emacs:hashall:histexpand:history:interactive-comments:monitor',
    BASHOPTS: 'checkwinsize:cmdhist:expand_aliases:histappend:progcomp',
  });
  await run(['-c', 'echo *.txt'], { SHELLOPTS: 'noglob' });
  await run(['-c', 'echo a'], { SHELLOPTS: 'xtrace' });
  await run(['-c', 'set +o pipefail; bash -c "false | true; echo \\\\$?"; env | grep ^SHELLOPTS='], { SHELLOPTS: 'pipefail' });
  await run(['-c', 'set -o pipefail; export SHELLOPTS; bash -c "false | true; echo \\\\$?"'], {});
  await run(['-c', '--', '-', 'echo unintended > report.txt'], {});
  await run(['-c', '-', 'echo intended > report.txt'], {});
})();
`,
} satisfies ParityCase;
