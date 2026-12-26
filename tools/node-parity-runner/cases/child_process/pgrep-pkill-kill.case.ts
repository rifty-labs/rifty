import type { ParityCase } from '../../src/types.ts';

/** `pgrep`, `pkill` and `kill` as programs over a program's own children (procps on Linux). */
export default {
  setup: { files: { 'project/serve.js': "console.log('up'); setInterval(() => {}, 1e6);" } },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const tag = 'pgrep-parity-' + process.pid;
const start = (name) => new Promise((resolve) => {
  const child = cp.spawn(name === 'd' ? process.execPath : 'node', ['serve.js', tag, name]);
  const ended = new Promise((end) => child.on('exit', (code, signal) => end(code + ' ' + signal)));
  child.stdout.once('data', () => resolve({ pid: child.pid, ended }));
});
(async () => {
  const [a, b, c, d] = await Promise.all(['a', 'b', 'c', 'd'].map(start));
  // A pid begins a line, or follows the option of a kill.
  const plain = (text) => text.replaceAll(tag, 'TAG').replaceAll(tag.slice(1), 'AG')
    .replace('-P ' + process.pid, '-P PARENT')
    .replace(/^\\d+(?= node)|(?<=^kill -\\d )\\d+/gm, (pid) =>
      'abcd'[[a, b, c, d].findIndex((child) => child.pid === Number(pid))]);
  const ends = (name, child) => new Promise((resolve) => {
    let text = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { text += data; });
    child.on('close', (code, signal) => {
      console.log(name, code, signal, JSON.stringify(plain(text)));
      resolve();
    });
  });
  const run = (line) => ends(plain(line), cp.spawn(line, { shell: true }));
  const program = (file, args) => ends(plain([file, ...args].join(' ')), cp.spawn(file, args));
  // The brackets keep the line's own sh from matching.
  const self = '[p]' + tag.slice(1);
  await run('pgrep -cf ' + self);
  await run("pgrep -af '" + self + " a'");
  await run('pgrep -P ' + process.pid + ' -x MainThread | wc -l');
  await program('pgrep', ['-f', tag + ' z']);
  await program('kill', ['-0', String(a.pid)]);
  await program('kill', ['-9', String(a.pid)]);
  console.log('a', await a.ended);
  await program('pkill', ['-INT', '-f', tag + ' b']);
  console.log('b', await b.ended);
  await run("pgrep -f '" + self + " c' | xargs kill");
  console.log('c', await c.ended);
  await run("pkill -f 'node serve.js " + self + " d'");
  console.log('d', await d.ended);
  await program('pkill', ['-f', tag]);
  await program('kill', ['x']);
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 4,
} satisfies ParityCase;
