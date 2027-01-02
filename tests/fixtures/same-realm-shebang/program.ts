/**
 * A same-realm `node` child running `#!` files (B09): per launcher and file kind its status, output
 * and error line, then `END`. Each line in one write: the Worker's own `process.stdout.write` adds a
 * newline (`backlog/runtime-js/default-realm-stdout-console-sink`). Parity
 * `child_process/same-realm-shebang`.
 */
export const PARENT = String.raw`const cp = require('node:child_process');
const fs = require('node:fs');
const body = "console.log('ran', typeof require, require('node:path').basename(process.argv[1]), process.argv.slice(2).join(','));\n";
const sb = '#!/usr/bin/env node\n';
const stack = "\n  const e = new Error('boom');\n  console.log(e.stack.split('\\n')[1].trim().replace(/\\(.*\\//, '('));\n";
const both = "console.log('pre'); console.error('Error pre');\n";
const exit = both + 'process.exit(0);\n';
const thrown = both + 'null.f;\n';
const rejected = "console.log('pre'); Promise.reject(new Error('r'));\n";
const files = {
  'sb.js': sb + body,
  'sb-noext': sb + body,
  'sb.ts': sb + 'const n: number = 1;\n' + body,
  'sb-crlf.js': '#!/usr/bin/env node\r\n' + body,
  'sb-only.js': '#!',
  'bom-sb.js': '\uFEFF' + sb + body,
  'line2-sb.js': '\n' + sb + body,
  'sb-stack.js': sb + stack,
  'cm-stack.js': '//' + sb.slice(2) + stack,
  'sb-exit.js': sb + exit,
  'cm-exit.js': '//' + sb.slice(2) + exit,
  'sb-throw.js': sb + thrown,
  'cm-throw.js': '//' + sb.slice(2) + thrown,
  'sb-reject.js': sb + rejected,
  'cm-reject.js': '//' + sb.slice(2) + rejected,
  'sb-exit-timer.js': sb + 'setTimeout(() => process.exit(3), 1);\n' + both,
  // Not a link: this Worker's OPFS store has none (opfs.files.symlink).
  'node_modules/.bin/tool': sb + body,
};
fs.mkdirSync('node_modules/.bin', { recursive: true });
for (const [name, text] of Object.entries(files)) fs.writeFileSync(name, text, { mode: 0o755 });
const said = (code, out, err) => {
  const fault = String(err).split('\n').find((line) => /^\w*Error\b/.test(line));
  return code + ' ' + JSON.stringify(out.replace(/\(\/(?:.*\/)?/g, '(')) + (fault === undefined ? '' : ' ' + fault);
};
const callback = (done) => (e, out, err) => done(said(e ? e.code : 0, out, err));
const streamed = (child, done) => {
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { err += chunk; });
  child.on('close', (code) => done(said(code, out, err)));
};
const runs = [];
for (const name of Object.keys(files).filter((name) => !name.includes('/')))
  runs.push(['execFile node ' + name, (done) => cp.execFile('node', [name, 'a'], callback(done))]);
// By node only: with no executor (the SDK's in-process runtime) a path is ENOENT (compat process.md
// «Commands other than node»).
runs.push(
  ['spawn node sb-noext', (done) => streamed(cp.spawn('node', ['sb-noext', 'a']), done)],
  ['fork sb.js', (done) => streamed(cp.fork('sb.js', ['a'], { silent: true }), done)],
  ['fork node_modules/.bin/tool', (done) => streamed(cp.fork('node_modules/.bin/tool', ['a'], { silent: true }), done)],
);
(async () => {
  const lines = [];
  for (const [label, start] of runs)
    lines.push(label + ' -> ' + (await new Promise((done) => {
      try { start(done); } catch (e) { done('threw ' + e.name + ' ' + e.message); }
    })));
  process.stdout.write(lines.join('\n') + '\nEND\n');
})();
`;
