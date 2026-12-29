// Each child is measured only if it starts through nyc's `ChildProcess.prototype.spawn`.
const { exec, execFile, fork, spawn } = require('node:child_process');
const ends = (child) => new Promise((resolve) => child.on('close', resolve));
(async () => {
  console.log(await ends(spawn(process.execPath, ['kid.cjs', '1'], { stdio: 'inherit' })));
  console.log(await ends(fork('./kid.cjs', ['3'])));
  console.log(await ends(execFile('node', ['kid.cjs', '2'])));
  console.log(await ends(exec('node kid.cjs 0')));
})();
