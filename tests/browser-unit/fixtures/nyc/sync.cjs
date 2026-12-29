// And through its `process.binding('spawn_sync').spawn`.
const { execFileSync, execSync, spawnSync } = require('node:child_process');
const { status, stdout } = spawnSync(process.execPath, ['kid.cjs', '1']);
console.log(status, String(stdout).trim());
console.log(String(execFileSync(process.execPath, ['kid.cjs', '3'])).trim());
console.log(String(execSync('node kid.cjs 2')).trim());
