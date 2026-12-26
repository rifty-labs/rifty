// What a parent holds when it dies of Ctrl-C, and what the next signal makes of it. Its child, which
// stops a moment later, needs each of these: `held.cjs <case>`, or `held.cjs over <case>` under a
// living program, so that in Node the terminal stays with the line.
const { fork, spawn } = require('node:child_process');
const fs = require('node:fs');
const { Worker, isMainThread } = require('node:worker_threads');
const db = () => new (require('node:sqlite').DatabaseSync)('held.db');
const start = (role, stdio = 'inherit', name = 'parent') =>
  spawn(process.execPath, [__filename, role], { stdio }).on('exit', (code, signal) =>
    console.log(`${name} sees ${code} ${signal}`),
  );
/** Woken by a promise of the engine's own, which death does not stop. */
const whenChildStops = async (run) => {
  let stopping = false;
  while (!stopping) {
    await WebAssembly.compile(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    try {
      stopping = fs.existsSync('stopping.txt');
    } catch {
      stopping = true;
    }
  }
  run();
};
const [role, under] = process.argv.slice(2);
const children = {
  child: () => {},
  saves() {
    const file = db();
    file.exec("INSERT INTO t VALUES ('saved')");
    console.log(`child ${file.prepare('SELECT v FROM t').get().v}`);
  },
  ignores: () => {},
};
const parents = {
  busy() {
    fork(__filename, ['child']).on('message', () => {
      console.log('parent RD');
      for (const end = Date.now() + 1000; Date.now() < end; );
      fs.writeFileSync('late.txt', 'late');
    });
  },
  // It sleeps in a poll of the terminal, with no clock (`poll_oneoff`, one `fd_read` of fd 0).
  polls() {
    fork(__filename, ['child']).on('message', () => {
      process.removeAllListeners('warning'); // Node: ExperimentalWarning
      const memory = new WebAssembly.Memory({ initial: 1 });
      const wasi = new (require('node:wasi').WASI)({ version: 'preview1' });
      wasi.initialize({ exports: { memory } });
      new Uint8Array(memory.buffer)[8] = 1;
      console.log('parent RD');
      wasi.wasiImport.poll_oneoff(0, 100, 1, 200);
      fs.writeFileSync('late.txt', 'late');
    });
  },
  log() {
    const log = fs.createWriteStream('log.txt');
    log.on('open', () => start('child', ['ignore', log, 'inherit']));
  },
  database() {
    const file = db();
    file.exec('CREATE TABLE t(v)');
    file.exec('BEGIN IMMEDIATE');
    start('saves');
  },
  read() {
    fs.read(0, Buffer.alloc(100), 0, 100, null, (_, count) => console.log(`parent read ${count}`));
    start('reads');
  },
  flows() {
    process.stdin.on('data', (line) => console.log(`parent takes ${line}`.trim()));
    start('reads');
  },
  terminal() {
    start('again');
    whenChildStops(() => {
      try {
        process.stdin.setRawMode(true);
      } catch {}
      process.stdin.write('parent wrote\n');
    });
  },
  kills() {
    const shell = spawn(`node ${__filename} child`, { shell: true, stdio: 'inherit' });
    process.on('SIGINT', () => shell.kill());
    shell.on('exit', () => console.log('parent sees its shell end'));
  },
  ignored: () => start('ignores'),
  thread() {
    const thread = new Worker(__filename, { argv: ['thread'] });
    whenChildStops(() => thread.terminate());
  },
};
if (!isMainThread) start('child');
else if (role === 'over') {
  for (const signal of ['SIGINT', 'SIGQUIT']) process.on(signal, () => {});
  start(under, 'inherit', 'over').on('exit', () => setTimeout(() => {}, 2500));
} else if (parents[role]) {
  for (const name of ['late.txt', 'log.txt', 'held.db', 'stopping.txt'])
    fs.rmSync(name, { force: true });
  parents[role]();
} else {
  let stopping = false;
  process.on('SIGINT', () => {
    if (role === 'ignores') return;
    if (stopping) return console.log('child hears again');
    stopping = true;
    // Typed ahead of its read: nobody else may take the line.
    const read = () =>
      process.stdin.once('data', (line) => {
        console.log(`child reads ${line}`.trim());
        process.stdin.pause();
      });
    if (role === 'reads') setTimeout(read, 700);
    fs.writeFileSync('stopping.txt', '');
    console.log('child stops');
    if (role === 'again') setTimeout(() => console.log('child waits'), 600);
    setTimeout(() => {
      children[role]?.();
      console.log('child stopped');
      process.exit(0);
    }, 1200);
  });
  setInterval(() => {}, 1000);
  console.error('child RD');
  process.send?.('up');
}
