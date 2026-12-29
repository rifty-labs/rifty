/** What the `node:test` cases share: `run([args, env?]…)` prints each child's whole result, times aside. */
export const RUN_NODE_TEST = `
const cp = require('node:child_process');
const cwd = process.cwd();
const clean = (text) => text.replaceAll('file://' + cwd, '<cwd>').replaceAll(cwd, '<cwd>')
  .replaceAll(process.execPath, 'node')
  // Absent where a page's clock did not tick within the test: Node's \`spec\` prints no zero.
  .replace(/ \\(\\d[\\d.]*ms\\)/g, '').replace(/duration_ms:? "?\\d[\\d.e-]*"?/g, 'duration_ms <ms>')
  .replace(/\\btime="\\d[\\d.e-]*"/g, 'time=""').replace(/timestamp="[^"]*"/g, 'timestamp=""')
  .replace(/hostname="[^"]*"/g, 'hostname=""')
  // An error's props open after its last frame, and Node's last one here is its own.
  .replace(/^( *(?:at )?.*:\\d+:\\d+\\)?) \\{$/gm, '$1')
  // How many of the runner's frames an error and its cause share.
  .replace(/^ *\\.{3} \\d+ lines matching cause stack trace \\.{3}\\n/gm, '')
  // A stack keeps the program's own places: no frame of the runner.
  .replace(/^ *(?:at (?![^\\n]*<cwd>)|(?:async )?[^\\n(]* \\((?!<cwd>)(?:node:|blob:|https?:|<anonymous>|file:|\\/)|async Promise\\.all).*\\n/gm, '');
const one = ([args, env]) => new Promise((resolve) => {
  const child = cp.spawn('node', args, { env: { ...process.env, NODE_TEST_CONTEXT: undefined, ...env } });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code, signal) => resolve(
    ['$ node ' + args.join(' '), code, signal, clean(out), err && 'stderr: ' + fatal(clean(err)).trimEnd()].join('\\n')));
});
// Node's own source line above the error is not printed, nor a frame of the runtime: its props open after the message.
// A stack rifty makes has no [ERR_…] behind the name; a path's length breaks the line of an array.
const fatal = (text) => /^Node\\.js v/m.test(text)
  ? text.replace(/^node:internal[^]*?\\n\\n/, '').replace(/ \\{$/gm, '')
    .replace(/^(\\w*Error) \\[\\w+\\]/gm, '$1').replace(/\\[\\s+('[^']*')\\s+\\]/g, '[ $1 ]')
  : text;
// Started together, printed in order.
const run = async (...lines) => {
  for (const text of await Promise.all(lines.map(one))) console.log(text);
};
`;
