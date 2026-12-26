/**
 * `tree-kill` and `concurrently -k` end programs whose SIGTERM listeners take their time. Expected:
 * Node 24.16.0, and dash 0.5.12, concurrently 10.1.0 and its tree-kill 1.2.2 (2026-12-24).
 */
export const treeKillFiles: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({
    name: 'tree-kill-programs',
    version: '1.0.0',
    private: true,
    scripts: {
      dev: 'concurrently -k -s first "node server.cjs" "node once.cjs"',
      tree: 'concurrently -k -s first "node parent.cjs" "node once.cjs"',
    },
    dependencies: { concurrently: '10.1.0' },
  }),
  // Says it runs, then ends 300 ms after its SIGTERM.
  'server.cjs': `const { writeFileSync } = require('node:fs');
process.on('SIGTERM', () => {
  console.log('server closing');
  setTimeout(() => { console.log('server closed'); process.exit(3); }, 300);
});
setInterval(() => {}, 1000);
writeFileSync('ready', '');
console.log('server ready');`,
  'plain.cjs': `setInterval(() => {}, 1000); console.log('server ready');`,
  // Its own child is a server; it ends after that one.
  'parent.cjs': `const child = require('node:child_process').spawn('node', ['server.cjs'], { stdio: 'inherit' });
child.on('exit', (code) => { console.log('parent saw', code); process.exit(4); });
process.on('SIGTERM', () => {});`,
  // Ends once the server runs.
  'once.cjs': `const { existsSync } = require('node:fs');
const timer = setInterval(() => { if (existsSync('ready')) clearInterval(timer); }, 20);`,
  // Outlives every SIGTERM.
  'stubborn.cjs': `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('server ready');`,
  // Kills its `sh` alone and stays, as the server under that \`sh\` does.
  'keeper.cjs': `const child = require('node:child_process').spawn('node stubborn.cjs; echo after', { shell: true });
child.stdout.on('data', () => child.kill());
child.on('exit', (code, signal) => console.log('orphaned by', signal));
setInterval(() => {}, 1000);`,
  'reader.cjs': `process.stdin.on('end', () => { console.log('stdin ended'); process.exit(); }).resume();
console.log('server ready');`,
  // Signals its `sh` alone when the program runs.
  'kill.cjs': `const { spawn } = require('node:child_process');
const run = (line) => new Promise((done) => {
  const child = spawn(line, { shell: true });
  const log = [];
  child.stdout.on('data', (d) => {
    log.push(...String(d).trim().split('\\n'));
    if (log.at(-1) === 'server ready') child.kill();
  });
  child.on('exit', (...end) => log.push('exit ' + end.join()));
  child.on('close', () => done(console.log([line, ...log].join(' | '))));
});
(async () => {
  for (const line of ['exec node server.cjs', 'exec node plain.cjs', 'node reader.cjs; echo after', 'exec sh -c "node reader.cjs; echo after"']) await run(line);
})();`,
  // Each tree is killed when its server runs; its lines are those of the pipe, its end last.
  'tree-kill.cjs': `const { spawn } = require('node:child_process');
const kill = require('tree-kill');
const run = (name, file, args) => new Promise((done) => {
  const child = spawn(file, args);
  let out = '';
  child.stderr.on('data', (d) => { out += d; });
  child.stdout.on('data', (d) => {
    out += d;
    if (String(d).includes('server ready')) kill(child.pid, 'SIGTERM', (error) => { out += 'killed ' + error + '\\n'; });
  });
  child.on('close', (code, signal) => {
    console.log([name, code, signal, ...out.trim().split('\\n')].join(' | '));
    done();
  });
});
(async () => {
  await run('node', 'node', ['server.cjs']);
  await run('node tree', 'node', ['parent.cjs']);
  await run('sh', '/bin/sh', ['-c', 'node server.cjs; echo after']);
  await run('sh, no listener', '/bin/sh', ['-c', 'node plain.cjs']);
  await run('sh over a node tree', '/bin/sh', ['-c', 'node parent.cjs; echo after']);
})();`,
};

const concurrently = (name: string, command: string, ...rest: string[]) =>
  [
    `[${name}] server ready`,
    '[1] node once.cjs exited with code 0',
    '--> Sending SIGTERM to other processes..',
    `[${name}] server closing`,
    `[${name}] server closed`,
    ...rest.map((line) => `[${name}] ${line}`),
    `[${name}] ${command} exited with code SIGTERM`,
    '',
  ].join('\n');

/** Each line with its stdout; the status is 0, stderr empty. */
export const treeKillRows: ReadonlyArray<readonly [line: string, stdout: string]> = [
  [
    'node tree-kill.cjs',
    `node | 3 |  | server ready | killed undefined | server closing | server closed
node tree | 4 |  | server ready | killed undefined | server closing | server closed | parent saw 3
sh |  | SIGTERM | server ready | killed undefined | server closing | server closed
sh, no listener |  | SIGTERM | server ready | killed undefined
sh over a node tree |  | SIGTERM | server ready | killed undefined | server closing | server closed | parent saw 3
`,
  ],
  [
    'node kill.cjs',
    `exec node server.cjs | server ready | server closing | server closed | exit 3,
exec node plain.cjs | server ready | exit ,SIGTERM
node reader.cjs; echo after | server ready | exit ,SIGTERM | stdin ended
exec sh -c "node reader.cjs; echo after" | server ready | exit ,SIGTERM | stdin ended
`,
  ],
  ['npm run -s dev', concurrently('0', 'node server.cjs')],
  ['npm run -s tree', concurrently('0', 'node parent.cjs', 'parent saw 3')],
];

/** Lines stopped once they print the marker: no process of theirs is left. */
export const stoppedRows: ReadonlyArray<readonly [line: string, marker: string]> = [
  ['node keeper.cjs', 'orphaned by SIGTERM'],
  ["sh -c 'node keeper.cjs; echo after'", 'orphaned by SIGTERM'],
  ["sh -c 'node stubborn.cjs; echo after'", 'server ready'],
  ['npx concurrently "node stubborn.cjs" "node keeper.cjs"', 'orphaned by SIGTERM'],
];
