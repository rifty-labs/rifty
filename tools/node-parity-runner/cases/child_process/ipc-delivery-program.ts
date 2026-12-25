/** When each end of a channel hears a message, a disconnect or a refused write. */
const READER = `
const mode = process.argv[2];
const log = (...args) => process.stdout.write([mode, ...args.map(String)].join(' ') + '\\n');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const next = () => new Promise((resolve) => process.once('message', resolve));
const tried = (error) => log(error === null ? 'sent' : [error.code, error.errno, error.syscall, error.message].join());
// The parent has closed its end by now, however slow the machine; this one has not read that yet.
const parentLeft = () => { for (const start = Date.now(); Date.now() - start < 100;); };
// A message that never arrives must not hold the child for good.
setTimeout(() => { log('stuck'); process.exit(4); }, 2500).unref();
const modes = {
  // Each read is its own tick: the second waits for the next listener.
  async pair() { log(await next(), await next()); },
  async late() { await wait(60); process.on('message', (...args) => log(args.length, args[0], args[1])); await wait(60); process.disconnect(); },
  throws() {
    process.on('uncaughtException', (error) => log('caught', error.message));
    process.on('disconnect', () => log('disconnect'));
    process.on('message', (m) => { log(m); if (m === 1) throw new Error('one'); });
  },
  async closed() {
    process.on('error', (error) => log('error', error.code));
    parentLeft();
    log(process.connected, process.send('ready', tried));
    process.send('again');
    await wait(60);
    log(process.connected, process.send('late', tried));
  },
  unhandled() { parentLeft(); process.send('ready'); },
  async busy() { process.once('message', (m) => log('message', m)); process.channel.unref(); await wait(60); },
  async polls() { for (let i = 0; i < 8 && process.connected; i++) await wait(25); log(process.connected); },
  replies() { process.send(1); process.send(2); process.once('message', (m) => { log(m); process.exit(0); }); },
  leaves() { process.send('a'); process.send('b'); process.exit(0); },
  swallows() { parentLeft(); process.send(1, null, { swallowErrors: true }); process.send(1, null, { swallowErrors: true }, () => log('called')); },
  twice() {
    process.on('error', (error) => log('error', error.code, error.message));
    process.on('disconnect', () => log('disconnect'));
    process.disconnect();
    process.disconnect();
    log('after');
  },
  listens() { process.on('message', () => {}); process.send('ready'); },
  idle() { process.on('disconnect', () => {}); },
};
`;

export const DELIVERY_FILES = {
  'project/reader.cjs': `${READER}modes[mode]();\n`,
  'project/reader.mjs': `${READER}await modes[mode]();\n`,
};

const RUN = `
const { fork } = require('node:child_process');
// In-process the free process is the host's.
const { cwd: here } = require('node:process');
const cwd = here();
const run = (mode, drive, file) => new Promise((resolve) => {
  const child = fork(file, [mode], { silent: true, cwd });
  let out = '';
  let failed = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { failed += d; });
  const ended = (stream) => new Promise((resolve) => stream.once('end', resolve));
  const exited = new Promise((resolve) => child.once('exit', resolve));
  // The line needs the code and all of both pipes; \`drive\` may resolve with what it prints after.
  // Not 'close': after the parent's disconnect Node never emits it.
  Promise.all([exited, ended(child.stdout), ended(child.stderr), drive(child)]).then(([code]) => {
    console.log(out + file, mode, code, /EPIPE/.test(failed));
    resolve();
  });
});
`;

/** The modes only the CommonJS reader runs. */
const CJS_MODES = `
  await run('replies', (c) => c.once('message', (...first) => {
    console.log(first.length, first[0]);
    setTimeout(() => c.once('message', (m) => { console.log(m); c.send('ack'); }), 60);
  }), 'reader.cjs');
  // Its replies wait for listeners a promise later, past its exit.
  await run('leaves', (c) => {
    const next = () => new Promise((resolve) => c.once('message', resolve));
    (async () => { console.log(await next()); console.log(await next()); })();
    c.on('disconnect', () => console.log('closed'));
    c.on('exit', () => console.log('exited'));
  }, 'reader.cjs');
  await run('swallows', (c) => c.disconnect(), 'reader.cjs');
  await run('idle', (c) => {
    c.on('error', (error) => console.log('error', error.code, error.message));
    c.on('disconnect', () => console.log('closed', c.connected));
    c.send(1, () => console.log('sent'));
    c.disconnect();
    c.disconnect();
    c.on('disconnect', () => console.log('listened after'));
    console.log('sync', c.connected, c.channel);
  }, 'reader.cjs');
  await run('twice', () => {}, 'reader.cjs');
`;

/**
 * The rows both readers run, over `files` (a same-realm child is a CommonJS file), then with `modes`
 * the ones only the CommonJS reader runs. Each row forks its own child: a split program prints the
 * same lines.
 */
export const deliveryProgram = (
  files: readonly string[],
  modes: boolean,
) => `${RUN}const pair = (c) => { c.send(1); c.send(2); };
(async () => {
  for (const file of ${JSON.stringify(files)}) {
    await run('pair', pair, file);
    await run('pair', (c) => { pair(c); c.disconnect(); }, file);
    await run('late', pair, file);
    await run('throws', (c) => { pair(c); c.disconnect(); }, file);
    await run('closed', (c) => { c.on('message', (m) => console.log('heard', m)); c.disconnect(); }, file);
    await run('unhandled', (c) => c.disconnect(), file);
    await run('busy', (c) => c.send(1), file);
    await run('polls', (c) => c.disconnect(), file);
  }
${modes ? CJS_MODES : ''}})();
`;

/** A disconnect from a pipe's end does not cost an ended child its 'close'. */
export const PIPE_ENDS = `
  for (const mode of ['listens', 'replies']) for (const event of ['end', 'close']) {
    await run(mode, async (c) => {
      if (mode === 'listens') c.once('message', () => c.kill());
      else c.send('exit');
      const closed = new Promise((resolve) => c.once('close', resolve));
      c.stdout.once(event, () => {
        // Not logged: the channel can be open still (compat process.md).
        if (c.connected) c.disconnect();
      });
      return closed.then(() => console.log('finished'));
    }, 'reader.cjs');
  }
`;

/** Worker routes: a killed child's channel is open for the ticks and promises behind the signal. */
export const AFTER_KILL = `
  for (const how of ['kill', 'pid']) for (const act of ['disconnect', 'send']) {
    await run('listens', (c) => {
      c.on('error', (error) => console.log('error', error.code));
      for (const event of ['disconnect', 'exit']) c.on(event, () => console.log(event));
      const stop = async () => { if (how === 'kill') c.kill(); else process.kill(c.pid); };
      c.once('message', async () => {
        await stop();
        for (let i = 0; i < 10; i++) await null;
        if (act === 'disconnect') c.disconnect();
        else console.log(c.send('z', (error) => console.log('sent', error?.code !== 'ERR_IPC_CHANNEL_CLOSED')));
        console.log('stopped');
      });
    }, 'reader.cjs');
  }
`;

/** How a channel ends with a child killed or gone. */
export const endsProgram = (rows: string) => `${RUN}(async () => {
  // A killed child's channel is open until its end is read. Node's write may meet EPIPE or not.
  for (const then of ['disconnect', 'send']) {
    await run('listens', (c) => {
      c.on('error', (error) => console.log('error', error.code));
      c.on('disconnect', () => console.log('closed', c.connected));
      c.on('exit', (code, signal) => console.log('exited', code, signal, c.connected));
      c.once('message', () => {
        console.log(c.kill(), c.connected, c.channel !== null);
        if (then === 'disconnect') c.disconnect();
        else console.log(c.send('z', (error) => console.log('sent', error?.code !== 'ERR_IPC_CHANNEL_CLOSED')));
        console.log('returned', c.connected);
      });
    }, 'reader.cjs');
  }
  ${rows}
})();
`;
