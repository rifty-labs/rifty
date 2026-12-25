// A server with no listener; its child tells it goodbye on Ctrl-C, before it ends.
const http = require('node:http');
const PORT = 4631;
if (process.argv[2] === 'child') {
  process.on('SIGINT', () => {
    const from = performance.now();
    http
      .get({ port: PORT }, () => process.exit(console.log('answered')))
      .on('error', ({ code }) => {
        const soon = performance.now() - from < 10_000;
        process.exit(console.log(/^ECONN(REFUSED|RESET)$/.test(code) && soon ? 'gone' : code));
      });
  });
  http.get({ port: PORT }, () => console.log('child RD'));
  setInterval(() => {}, 1000);
} else {
  http
    .createServer((_, res) => res.end())
    .listen(PORT, () =>
      require('node:child_process').spawn(process.execPath, [__filename, 'child'], {
        stdio: 'inherit',
      }),
    );
}
