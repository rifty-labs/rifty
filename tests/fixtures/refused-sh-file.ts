/**
 * A sh file that writes first and asks last for what rifty lacks (ADR-0618): its sh reads the whole
 * file, names the lack on stderr and ends with 1, nothing of the file run. The program starts it by
 * every form of `child_process`; none throws, as with any child that fails.
 */
export const REFUSED_SH_FILES: Readonly<Record<string, string>> = {
  'refused.sh': '#!/bin/sh\necho early\necho early >marker\numask 022\n',
  'syntax.sh': '#!/bin/sh\necho early\necho early >marker\nif true; then\n',
  'lost.sh': '#!/no/such\necho early\n',
  'refused.cjs': `const cp = require('node:child_process');
const { existsSync } = require('node:fs');
const seen = {};
const ended = (child) => new Promise((resolve) => {
  let out = '';
  let err = '';
  child.stdout?.on('data', (d) => { out += d; });
  child.stderr?.on('data', (d) => { err += d; });
  child.on('error', (e) => resolve(e.code));
  child.on('close', (code) => resolve([child.pid > 0, code, out, err]));
});
const called = (start) => new Promise((resolve) => {
  start((error, out, err) => resolve([error.code, error.message, out, err]));
});
const thrown = (start) => {
  try {
    return start();
  } catch (error) {
    return [error.status ?? error.feature, String(error.stdout ?? ''), String(error.stderr ?? '')];
  }
};
const synced = ({ error, status, stdout, stderr }) => [error?.code ?? status, String(stdout), String(stderr)];
(async () => {
  seen.spawn = await ended(cp.spawn('./refused.sh'));
  seen.ignored = await ended(cp.spawn('./refused.sh', { stdio: 'ignore' }));
  seen.sh = await ended(cp.spawn('sh', ['refused.sh']));
  seen.line = await ended(cp.spawn('./refused.sh', { shell: true }));
  seen.exec = await called((done) => cp.exec('exec ./refused.sh', done));
  seen.execFile = await called((done) => cp.execFile('./refused.sh', done));
  seen.spawnSync = thrown(() => synced(cp.spawnSync('./refused.sh')));
  seen.execFileSync = thrown(() => cp.execFileSync('./refused.sh', { stdio: 'pipe' }));
  // An IPC channel is refused first, at the call: no sh file has one, whatever it holds.
  seen.ipc = thrown(() => cp.spawn('./refused.sh', { stdio: ['pipe', 'pipe', 'pipe', 'ipc'] }).pid);
  seen.syntax = await ended(cp.spawn('./syntax.sh'));
  seen.lost = await ended(cp.spawn('./lost.sh'));
  seen.marker = existsSync('marker');
  console.log(JSON.stringify(seen));
})();
`,
};

/** What {@link REFUSED_SH_FILES}' program sees in `root`; `sync`: the host has synchronous children. */
export function refusedShFile(root: string, sync: boolean) {
  const why = `Not implemented: shell.builtin (${root}/refused.sh: line 4: \`umask\`: this shell builtin (alias, declare, …) is not implemented yet — use a node script)\n`;
  const told = `sh: ${why}`;
  // Found by a line's own sh, which tells it as it tells any command's failure: by the command.
  const inLine = `./refused.sh: ${why}`;
  const run = [true, 1, '', told];
  const failed = [1, '', told];
  return {
    spawn: run,
    ignored: [true, 1, '', ''],
    sh: run,
    line: [true, 1, '', inLine],
    exec: [1, `Command failed: exec ./refused.sh\n${inLine}`, '', inLine],
    execFile: [1, `Command failed: ./refused.sh\n${told}`, '', told],
    spawnSync: sync ? failed : ['child_process.spawnSync', '', ''],
    execFileSync: sync ? failed : ['child_process.execFileSync', '', ''],
    ipc: ['child_process.spawn.ipc-command', '', ''],
    syntax: [
      true,
      2,
      '',
      './syntax.sh: 5: Syntax error: end of file unexpected (expecting "fi")\n',
    ],
    lost: 'ENOENT',
    marker: false,
  };
}
