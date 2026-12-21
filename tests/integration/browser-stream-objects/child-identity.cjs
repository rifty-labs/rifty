// A worker child owns a whole realm. Its HTTP classes and stream must share one core.
if (process.argv[2] === 'child') {
  const { Readable } = require('node:stream');
  const { IncomingMessage } = require('node:http');
  console.log(`CHILD HTTP ${IncomingMessage.prototype instanceof Readable}`);
} else {
  const child = require('node:child_process').spawn('node', ['main.cjs', 'child']);
  child.stdout.pipe(process.stdout);
  child.stderr.pipe(process.stderr);
  child.on('close', (code) => {
    process.exitCode = code ?? 1;
  });
}
