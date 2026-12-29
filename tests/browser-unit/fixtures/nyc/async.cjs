// With an environment of its own a child is measured only if it starts through nyc's
// `ChildProcess.prototype.spawn`: nyc's settings are not in it.
const { exec, execFile, fork, spawn } = require('node:child_process');
const env = { PATH: process.env.PATH };
const ends = (child) => new Promise((resolve) => child.on('close', resolve));
(async () => {
  console.log(await ends(spawn(process.execPath, ['kid.cjs', '1'], { env, stdio: 'inherit' })));
  console.log(await ends(fork('./kid.cjs', ['3'], { env })));
  console.log(await ends(execFile('node', ['kid.cjs', '2'], { env })));
  console.log(await ends(exec('node kid.cjs 0', { env })));
})();
