// A program asleep in a synchronous call when the key comes: `sleeping.cjs <parent: L|n> <child: L|n> <call>`.
const { execFileSync, execSync, spawnSync } = require('node:child_process');
const [role, own, call] = process.argv.slice(2);
if (role === 'child') {
  if (own === 'L')
    process.on('SIGINT', () => {
      console.error('child hears');
      setTimeout(() => {
        console.error('child done');
        process.exit(5);
      }, 300);
    });
  setInterval(() => {}, 1000);
  console.error('child RD');
} else {
  if (role === 'L') process.on('SIGINT', () => console.log('parent hears'));
  process.on('exit', (code) => console.log(`parent exit ${code}`));
  const args = [__filename, 'child', own];
  const options = { stdio: ['ignore', 'pipe', 'inherit'] };
  const run = {
    execSync: () => execSync(`node sleeping.cjs child ${own}`, options),
    execFileSync: () => execFileSync(process.execPath, args, options),
    spawnSync: () => spawnSync(process.execPath, args, options),
  }[call];
  try {
    const { status, signal } = run();
    console.log(`returned ${status} ${signal}`);
  } catch (error) {
    console.log(`threw ${error.status} ${error.signal}`);
  }
  setTimeout(() => console.log('parent goes on'), 100);
}
