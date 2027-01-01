/**
 * What a `node` child's fds 1 and 2 are, by each stdio its parent gives (B08): pipes are sockets,
 * `ignore` /dev/null, a file the file; `fstat` sync and callback, at its start and after awaits.
 * Emscripten's NODERAWFS (`@img/sharp-wasm32`) stats them at its start. Not fd 0: a same-realm
 * child's descriptor input is `fs.stdin`'s refusal (`backlog/runtime-js/same-realm-child-process-object-shape`).
 * Not `inherit`: the harness program is not told its own. A file's mode is the umask's: its name only.
 */
export const CHILD = `const fs = require('node:fs');
const tty = require('node:tty');
const [result, ...names] = process.argv.slice(2);
const kinds = ['isFile', 'isFIFO', 'isCharacterDevice', 'isSocket', 'isDirectory'];
const describe = (s) => {
  const file = names.find((name) => fs.statSync(name).ino === s.ino);
  return kinds.filter((name) => s[name]()).join() + (file ? ' =' + file : ' ' + s.mode.toString(8));
};
const said = (fn) => { try { return describe(fn()); } catch (e) { return e.code || e.name; } };
const lines = [];
const look = async (when) => {
  for (const fd of [1, 2]) {
    const callback = await new Promise((done) =>
      fs.fstat(fd, (e, s) => done(e ? e.code || e.name : describe(s))));
    const stream = fd === 1 ? process.stdout : process.stderr;
    lines.push([when, fd, said(() => fs.fstatSync(fd)), callback, tty.isatty(fd), !!stream.isTTY].join(' '));
  }
};
lines.push('start ' + said(() => fs.fstatSync(1)) + ' / ' + said(() => fs.fstatSync(2)));
(async () => {
  await look('first');
  await new Promise((done) => setTimeout(done, 5));
  await fs.promises.readFile('child.cjs');
  await look('after');
})().finally(() => fs.writeFileSync(result, lines.join('\\n') + '\\n'));
`;

/**
 * Starts `child.cjs` (in its cwd) once per stdio; prints what each said, then `END`. By lines: the
 * Worker's own `process.stdout.write` adds one (`backlog/runtime-js/default-realm-stdout-console-sink`).
 */
export const PARENT = `const cp = require('node:child_process');
const fs = require('node:fs');
const opened = (name) => new Promise((done) => {
  const stream = fs.createWriteStream(name).on('open', () => done(stream));
});
const runs = [
  ['default', () => ({})],
  ['pipes', () => ({ stdio: ['ignore', 'pipe', 'pipe'] })],
  ['ignore', () => ({ stdio: 'ignore' })],
  ['fds', () => { const fd = fs.openSync('f-fds', 'w'); return { stdio: ['ignore', fd, fd] }; }, 'f-fds'],
  ['mixed', () => ({ stdio: ['pipe', 'pipe', 'ignore'] })],
  ['pipe-fd', () => ({ stdio: ['ignore', 'pipe', fs.openSync('f-pipe-fd', 'a')] }), 'f-pipe-fd'],
  ['stream', async () => ({ stdio: ['ignore', await opened('f-stream'), 'ignore'] }), 'f-stream'],
  ['execFile'],
  ['fork'],
];
(async () => {
  for (const [label, options, ...names] of runs) {
    const r = 'r-' + label;
    const args = [r, ...names];
    const status = await new Promise(async (done) => {
      if (label === 'execFile') return cp.execFile('node', ['child.cjs', ...args], (e) => done(e ? e.code : 0));
      const child = label === 'fork'
        ? cp.fork('child.cjs', args, { silent: true })
        : cp.spawn('node', ['child.cjs', ...args], await options());
      child.stdout?.resume();
      child.stderr?.resume();
      child.stdin?.end();
      child.on('close', done);
    });
    let text;
    try { text = fs.readFileSync(r, 'utf8'); } catch (e) { text = e.code + '\\n'; }
    console.log('== ' + label + ' ' + status + '\\n' + text.trimEnd());
  }
  console.log('END');
})();
`;
