// A build script with no signal listener: one step after another.
const { spawnSync } = require('node:child_process');
for (const step of ['one', 'two']) {
  console.log(`step ${step}`);
  spawnSync('node', ['levels.cjs', 'direct', 'n'], { stdio: 'inherit' });
}
