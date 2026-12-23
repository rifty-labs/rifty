/** A disconnect reaches the other end behind the messages sent before it, however early it is called. */
const CHILD = `
const mode = process.argv[2];
const log = (...args) => process.stdout.write([mode, ...args.map(String)].join(' ') + '\\n');
// A lost disconnect would hold the child for good.
const stuck = setTimeout(() => { log('stuck', process.connected); process.exit(4); }, 3000);
if (mode === 'deaf') {
  setTimeout(() => { log(process.connected, process.channel); clearTimeout(stuck); }, 100);
} else {
  process.on('disconnect', () => { log('disconnect', process.connected); clearTimeout(stuck); });
}
if (mode === 'ready') process.send('up');
if (mode === 'job') process.on('message', (m) => log('message', m, process.connected));
if (mode === 'child') {
  process.disconnect();
  log('after', process.connected);
  setTimeout(() => {}, 150);
}
`;

export const DISCONNECT_FILES = {
  'project/disconnect.cjs': CHILD,
  'project/disconnect.mjs': CHILD,
};

/** `files`: the children that connect late; a same-realm child is a CommonJS file. */
export const disconnectProgram = (files: readonly string[]) => `
const { fork } = require('node:child_process');
// In-process the free process is the host's.
const { cwd: here, nextTick } = require('node:process');
const cwd = here();
const run = (mode, drive, file = 'disconnect.cjs') => new Promise((resolve) => {
  const child = fork(file, [mode], { silent: true, cwd });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('exit', (code) => setTimeout(() => { console.log(out + file, mode, code); resolve(); }, 10));
  drive(child);
});
(async () => {
  await run('ready', (c) => c.on('message', () => c.disconnect()));
  await run('ready', (c) => c.on('message', () => { c.removeAllListeners('disconnect'); c.disconnect(); }));
  for (const file of ${JSON.stringify(files)}) {
    await run('early', (c) => c.disconnect(), file);
    await run('job', (c) => { c.send('one'); c.send('two'); c.disconnect(); }, file);
    await run('deaf', (c) => { c.send('lost'); c.disconnect(); }, file);
  }
  await run('child', (c) => c.on('disconnect', () => {
    console.log('parent disconnect', c.connected, c.channel, c.send('late', (e) => console.log('late', e.code)));
  }));
  await run('order', (c) => {
    nextTick(() => console.log('tick 1'));
    c.send('x', () => { console.log('sent'); c.disconnect(); });
    nextTick(() => console.log('tick 2'));
  });
})();
`;
