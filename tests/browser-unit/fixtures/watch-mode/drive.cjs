// Runs `node --watch` as a child, edits its files and prints what it did, without times, as strings (a
// terminal colours other values): the same text from Node and from rifty. `node drive.cjs <scenario>…`
const { spawn, execFile, fork } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');

const PORT = 4817;
let out = '';
let watcher;
const heard = new Set();
const take = (text) => {
  out += text;
  for (const check of [...heard]) check();
};
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
/** The watcher has printed `text` `times` times. */
const until = (text, times = 1) =>
  new Promise((done) => {
    const check = () => {
      if (out.split(text).length <= times) return;
      heard.delete(check);
      clearTimeout(limit);
      done(true);
    };
    const limit = setTimeout(() => {
      heard.delete(check);
      console.log(`NEVER ${text} x${times}, only:\n${out}`);
      done(false);
    }, 20_000);
    heard.add(check);
    check();
  });
/** An edit after the new process has told its files; then what the edit led to. */
const edit = async (file, text, then) => {
  await wait(300);
  const times = out.split(then).length;
  fs.writeFileSync(file, text);
  return until(then, times);
};
const watch = (args, options = {}) => {
  out = '';
  const own = spawn(process.execPath, args, { stdio: 'pipe', ...options });
  watcher = own;
  for (const stream of [own.stdout, own.stderr])
    stream.on('data', (text) => {
      if (own === watcher) take(text);
    });
};
const stop = async (signal) => {
  await wait(200);
  const ended = new Promise((done) => watcher.once('exit', (...how) => done(how.join(' '))));
  watcher.kill(signal);
  return `${signal}: ${await ended}`;
};
const get = () =>
  new Promise((done) => {
    http
      .get({ port: PORT, agent: false }, (answer) => {
        let body = '';
        answer.on('data', (text) => {
          body += text;
        });
        answer.on('end', () => done(body));
      })
      .on('error', (error) => done(error.code));
  });
const children = () =>
  new Promise((done) =>
    execFile('ps', ['--ppid', `${watcher.pid}`, '-o', 'pid', '--no-headers'], (_error, pids) =>
      done(pids.split('\n').filter((line) => line.trim() !== '').length),
    ),
  );
/** Without stacks: their frames are each engine's own. */
const said = () =>
  out
    .split('\n')
    .filter((line) => /^(Completed|Failed|Restarting|Waiting|Gracefully|> )/.test(line))
    .join('\n');

const server = (name) => `import { text } from './lib.mjs';
import http from 'node:http';
http.createServer((_ask, answer) => answer.end('${name} ' + text)).listen(${PORT}, () => console.log('> up'));
`;

const scenarios = {
  /** 30 edits: each time the new code answers, one process of the program lives, the port was free. */
  async edits() {
    fs.writeFileSync('server.mjs', server('v0'));
    fs.writeFileSync('lib.mjs', "export const text = 'a';");
    watch(['--watch', './server.mjs', '--flag', 'two words']);
    await until('> up');
    const seen = [];
    for (let i = 1; i <= 30; i++) {
      if (i % 2 === 0) await edit('lib.mjs', `export const text = 'a${i}';`, '> up');
      else await edit('server.mjs', server(`v${i}`), '> up');
      seen.push(`${await get()} (${await children()})`);
    }
    console.log(seen.join('\n'));
    console.log(said().split('\n').slice(0, 3).join('\n'));
    console.log(
      `restarts ${out.split('Restarting').length - 1} EADDRINUSE ${/EADDRINUSE/.test(out)}`,
    );
    console.log(await stop('SIGTERM'), await get());
  },
  /** A start that fails, and the edit that mends it. */
  async failures() {
    for (const [file, bad] of [
      ['broken.cjs', 'let = ;'],
      ['throws.cjs', "throw new Error('no')"],
      ['module.mjs', 'export default ;'],
      ['typed.ts', 'const x: = 1;'],
    ]) {
      fs.writeFileSync(file, bad);
      fs.writeFileSync('main.cjs', `require('./${file}'); console.log('> mended');`);
      watch(['--watch', 'main.cjs']);
      await until('Failed');
      await edit(file, '', '> mended');
      await until('Completed');
      console.log(`${file}\n${said()}`, await stop('SIGINT'));
    }
    watch(['--watch', 'none.cjs']);
    await until('Failed');
    console.log(`no file\n${said()}`, await stop('SIGTERM'));
  },
  /** Under a load hook: the file whose load fails is watched, the edit that mends it restarts. */
  async hooked() {
    fs.writeFileSync(
      'pass.mjs',
      "import { registerHooks } from 'node:module'; registerHooks({ load: (url, context, next) => next(url, context) });",
    );
    fs.writeFileSync('app.mjs', "import './routes.ts';");
    for (const [main, file] of [
      ['app.mjs', 'routes.ts'],
      ['typed.ts', 'typed.ts'],
    ]) {
      fs.writeFileSync(file, 'const x: = 1;');
      watch(['--watch', '--import', './pass.mjs', main]);
      await until('Failed');
      await edit(file, "const x: number = 1; console.log('> mended');", '> mended');
      await until('Completed');
      console.log(`${file}\n${said()}`, await stop('SIGINT'));
    }
  },
  /** What the old process is told, and how long it is waited for. */
  async signals() {
    const program = `const fs = require('node:fs');
process.on('SIGUSR2', () => { console.log('> SIGUSR2'); process.exit(3); });
process.on('SIGTERM', () => {
  console.log('> SIGTERM');
  setInterval(() => { if (fs.existsSync('go')) process.exit(3); }, 25);
});
setInterval(() => {}, 1e3); console.log('> up');`;
    for (const args of [['--watch-kill-signal=SIGUSR2'], []]) {
      fs.writeFileSync('slow.cjs', program);
      watch(['--watch', ...args, 'slow.cjs']);
      await until('> up');
      const report = args.length ? '> new' : 'Waiting for graceful termination';
      await edit('slow.cjs', "console.log('> new');", report);
      if (!args.length) fs.writeFileSync('go', '');
      await until('Completed');
      console.log(`${args}\n${said()}`, await stop('SIGTERM'));
    }
    // Saves while the old process ends are one restart.
    fs.unlinkSync('go');
    fs.mkdirSync('many');
    fs.writeFileSync('slow.cjs', program);
    watch(['--watch-path=many', 'slow.cjs']);
    await until('> up');
    fs.writeFileSync('many/x', 'start');
    await until('> SIGTERM');
    for (let i = 0; i < 5; i++) {
      // Separate saves beyond the debounce so each can trigger a restart.
      await wait(300);
      fs.writeFileSync('many/x', `${i}`);
    }
    // No acknowledgement of a discarded change. Allow 5× Node's 200 ms debounce after the last save.
    await wait(1000);
    fs.writeFileSync('go', '');
    await until('> up', 2);
    await wait(700);
    console.log(`many\n${said()}`);
    watcher.kill('SIGTERM');
    await new Promise((done) => watcher.once('exit', done));
    fs.writeFileSync(
      'own.cjs',
      "process.on('SIGINT', () => process.exit(7)); setInterval(() => {}, 1e3); console.log('> up');",
    );
    watch(['--watch', 'own.cjs']);
    await until('> up');
    console.log('its own exit code', await stop('SIGINT'));
    watch(['--watch', '--watch-kill-signal=NOPE', 'own.cjs']);
    const refusal = 'TypeError [ERR_UNKNOWN_SIGNAL]: Unknown signal: NOPE';
    console.log(`no such signal ${await until(refusal)}`);
    for (const args of [[], ['--watch-preserve-output']]) {
      fs.writeFileSync('colour.cjs', '');
      const env = { ...process.env, FORCE_COLOR: '1' };
      watch(['--watch', ...args, 'colour.cjs'], { env });
      await until('Completed');
      await edit('colour.cjs', ' ', 'Completed');
      await stop('SIGTERM');
      console.log(JSON.stringify(out));
    }
  },
  /** `--watch-path`, env files, stdin, a watcher that is itself a fork. */
  async options() {
    fs.mkdirSync('src/deep', { recursive: true });
    fs.writeFileSync('src/deep/x.txt', '1');
    fs.writeFileSync('path.cjs', "console.log('> up', typeof process.send, process.argv.length);");
    watch(['--watch-path=src', 'path.cjs', 'one']);
    await until('Completed');
    await edit('src/deep/x.txt', '2', 'Completed');
    await edit('src/new.txt', '1', 'Completed');
    console.log(`watch-path\n${said()}`, await stop('SIGTERM'));

    watch(['--watch-path=absent', 'path.cjs']);
    console.log(`absent ${await until('Completed')}`);
    watcher.kill('SIGKILL');
    watch(['--watch', '--env-file-if-exists=absent', 'path.cjs']);
    console.log(`absent env file ${await until('Completed')}`);
    watcher.kill('SIGKILL');
    watch(['--watch', 'path.cjs', '--env-file=absent']);
    const [code] = await new Promise((done) => watcher.once('close', (...how) => done(how)));
    console.log(`no env file: ${code} ${out.replace(/^.*node: /, '')}`);

    fs.writeFileSync('.env', 'V=1');
    // Node 24.16 aborts when it closes the watcher of a file that was not there.
    fs.writeFileSync('.more', 'W=1');
    fs.writeFileSync(
      'env.cjs',
      "console.log('> V', process.env.V, process.env.W, process.execArgv.join());",
    );
    watch(['--watch', '--env-file=.env', '--env-file-if-exists=.more', 'env.cjs']);
    await until('Completed');
    await edit('.env', 'V=2', 'Completed');
    console.log(`env\n${said()}`, await stop('SIGTERM'));

    const echo = (name) =>
      `process.stdin.on('data', (text) => console.log('> ${name}', String(text))); console.log('> up');`;
    fs.writeFileSync('in.cjs', echo('first'));
    watch(['--watch', 'in.cjs']);
    await until('> up');
    watcher.stdin.write('one');
    await until('> first one');
    await edit('in.cjs', echo('second'), '> up');
    watcher.stdin.write('two');
    await until('> second two');
    console.log(`stdin\n${said()}`, await stop('SIGTERM'));

    fs.writeFileSync(
      'talk.cjs',
      "process.on('message', (text) => process.send('re ' + text)); console.log('> up');",
    );
    out = '';
    watcher = fork('./talk.cjs', {
      execArgv: ['--watch'],
      silent: true,
      env: { ...process.env, WATCH_REPORT_DEPENDENCIES: '1' },
    });
    watcher.stdout.on('data', take);
    watcher.on('message', (message) =>
      take(`> ${JSON.stringify(message).replaceAll(__dirname, '')}\n`),
    );
    await until('> up');
    watcher.send('hi');
    await until('re hi');
    await edit(
      'talk.cjs',
      "process.on('message', (text) => process.send('new ' + text)); console.log('> up');",
      '> up',
    );
    watcher.send('hi');
    await until('new hi');
    console.log(`fork\n${said().split('\n').sort().join('\n')}`, await stop('SIGTERM'));
  },
  /** Which files restart it: a preload's, JSON, `import()`, a thread's; not one the program reads. */
  async graph() {
    const threads = process.argv.includes('threads');
    const files = {
      'pre.cjs': "console.log('> pre');",
      'data.json': '{}',
      'late.mjs': '',
      'read.txt': '1',
      ...(threads && { 'dep.cjs': '' }),
    };
    for (const [file, text] of Object.entries(files)) fs.writeFileSync(file, text);
    fs.writeFileSync('body.cjs', "require('./dep.cjs')");
    fs.writeFileSync(
      'all.cjs',
      `require('./data.json');
import('./late.mjs').then(() => console.log('> ran'));
require('node:fs').readFileSync('read.txt');
${threads ? "new (require('node:worker_threads').Worker)('./body.cjs');" : ''}`,
    );
    watch(['--watch', '-r', './pre.cjs', 'all.cjs']);
    await until('Completed');
    for (const [file, text] of Object.entries(files))
      if (file !== 'read.txt') console.log(`${file} ${await edit(file, `${text} `, 'Completed')}`);
    // Nor one it loads no more.
    fs.writeFileSync('gone.cjs', '');
    const text = fs.readFileSync('all.cjs', 'utf8');
    await edit('all.cjs', `${text}require('./gone.cjs');`, 'Completed');
    await edit('all.cjs', text, 'Completed');
    await wait(300);
    const times = out.split('Restarting').length;
    fs.writeFileSync('gone.cjs', ' ');
    fs.writeFileSync('read.txt', '2');
    await wait(1500);
    console.log(`read.txt ${out.split('Restarting').length > times}`);
    console.log(await stop('SIGTERM'));
  },
};

setTimeout(() => {
  console.log(`TOO LONG\n${out}`);
  watcher.kill('SIGKILL');
  process.exit(1);
}, 110_000).unref();
(async () => {
  for (const name of process.argv.slice(2)) await scenarios[name]?.();
  process.exit();
})();
