/** What the `node` command-line cases share: `run(args)` prints one child's whole result. */
export const RUN_NODE = `
const cp = require('node:child_process');
const cwd = process.cwd();
// \`node\` is what each side is started as: its path, version and name are not compared.
const clean = (text) => text.replaceAll(cwd, '<cwd>').replaceAll(process.execPath, 'node')
  .replaceAll(process.version, '<version>').replaceAll('Use \`' + process.argv0 + ' ', 'Use \`node ')
  .replace(/\\(node:\\d+\\)/g, '(node:PID)')
  // An error's brace: behind its last frame in Node, behind its message where rifty drops its own frames.
  .replace(/ \\{$/gm, '');
// An error report without frames, Node's own source line above them and its trailer.
const report = (text) => clean(text).split('\\n')
  .filter((l) => !/^\\s+at |^Node\\.js |^$|^node:internal|^  throw err;$|^  \\^$|^\\{$/.test(l));
const run = (args, { env, input = '', show = clean } = {}) => new Promise((resolve) => {
  const child = cp.spawn('node', args, { env: { ...process.env, ...env } });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code, signal) => {
    console.log(JSON.stringify(args), JSON.stringify(env), JSON.stringify([code, signal, clean(out), show(err)]));
    resolve();
  });
  child.stdin.on('error', () => {}).end(input);
});
`;
