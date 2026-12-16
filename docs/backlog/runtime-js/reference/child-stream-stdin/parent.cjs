const cp = require('node:child_process');
const fs = require('node:fs');
const [op, mode] = process.argv.slice(2);
const fd = mode === 'file' ? fs.openSync('body', 'r') : undefined;
try {
  const c = cp.spawn('node', ['probe.cjs', op], {
    stdio: [fd ?? (mode === 'data' || mode === 'empty' ? 'pipe' : mode), 'pipe', 'pipe'],
  });
  const timer = setTimeout(() => {
    console.log('@timeout;');
    c.kill();
  }, 3500);
  let out = '';
  let err = '';
  c.stdout.on('data', (b) => {
    out += b;
  });
  c.stderr.on('data', (b) => {
    err += b;
  });
  c.on('error', (e) => console.log(`@err=${e.code};`));
  c.on('close', (code, signal) => {
    clearTimeout(timer);
    console.log(`${out}@exit=${code},${signal};${err ? `@stderr=${err.split('\n')[0]};` : ''}`);
  });
  if (c.stdin) {
    c.stdin.on('error', (_e) => {});
    c.stdin.end(mode === 'data' ? 'abc\n' : '');
  }
} catch (e) {
  console.log(`@launch=${e.feature || e.code || e.name};`);
} finally {
  if (fd !== undefined) fs.closeSync(fd);
}
