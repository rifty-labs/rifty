// A dev server with a child: both hear SIGTERM, each in its own time.
const { spawn } = require('node:child_process');
const http = require('node:http');
if (process.argv[2] === 'child') {
  process.on('SIGTERM', () => {
    console.log('child got SIGTERM');
    if (!process.argv[3]) process.exit(0);
  });
  setInterval(() => {}, 1000);
  console.log('child up');
} else {
  const deaf = process.argv[2] === 'deaf' ? ['deaf'] : [];
  spawn(process.execPath, [__filename, 'child', ...deaf], { stdio: 'inherit' });
  const server = http
    .createServer((_, res) => res.end('ok'))
    .listen(process.env.PORT ?? 0, () => console.log('RD'));
  process.on('SIGTERM', () => {
    console.log('server got SIGTERM');
    if (deaf.length === 0) setTimeout(() => server.close(() => process.exit(5)), 300);
  });
}
