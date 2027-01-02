/** A `#!` file a same-realm `node` child runs: every launcher, every file kind, as Node (B09). */
import type { ParityCase } from '../../src/types.ts';

const BODY = `console.log('ran', typeof require, require('node:path').basename(process.argv[1]), process.argv.slice(2).join(','));\n`;
const SB = '#!/usr/bin/env node\n';
const FILES: Record<string, string> = {
  'sb.js': SB + BODY,
  'sb.cjs': SB + BODY,
  'sb-noext': SB + BODY,
  'sb.ts': `${SB}const n: number = 1;\n${BODY}`,
  'sb-flags.js': `#!/usr/bin/env -S node --no-warnings\n${BODY}`,
  'sb-direct.js': `#!/usr/bin/node\n${BODY}`,
  'sb-crlf.js': `#!/usr/bin/env node\r\n${BODY.replace('\n', '\r\n')}`,
  'sb-cr.js': `#!/usr/bin/env node\r${BODY}`,
  'sb-ls.js': `#!/usr/bin/env node\u2028${BODY}`,
  'sb-ps.js': `#!/usr/bin/env node\u2029${BODY}`,
  'sb-no-space.js': `#!node\n${BODY}`,
  'sb-only.js': '#!',
  'sb-only-line.js': '#!/usr/bin/env node',
  'sb-empty.js': SB,
  'sb-blank.js': `${SB}\n\n`,
  // A `#!` is a comment only at the very start: after a BOM, a newline or a space it is none.
  'bom-sb.js': `\uFEFF${SB}${BODY}`,
  'line2-sb.js': `\n${SB}${BODY}`,
  'space-sb.js': ` ${SB}${BODY}`,
  'sb-sb.js': `${SB}${SB}${BODY}`,
  // Below the line the program is read as written: a `#!` inside a string or a comment stays.
  'sb-text.js': `${SB}console.log('#!' + "/x", /*#!*/ 1); // #!\n`,
};

const c: ParityCase = {
  // Declared (Node's side, compat shell.md «Running a file»): any absolute `…/node` runs with node,
  // present or not (backlog shell/shebang-node-interpreter-not-checked), and a file without the
  // execute bit starts. Worker route, on main too: parity child_process/shebang-absent-node-interpreter.
  nodeDeclared: (stdout) =>
    stdout.replace(
      /(execFile \.\/(sb-missing|sb-noexec) ->) (?:ENOENT|EACCES) ""/g,
      '$1 0 "ran function $2 a\\n"',
    ),
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  // About forty children one after another.
  drainCapMs: 20000,
  setup: {
    files: {
      ...Object.fromEntries(Object.entries(FILES).map(([name, text]) => [`project/${name}`, text])),
      'project/node_modules/tool/cli.js': SB + BODY,
    },
  },
  code: `
    const cp = require('node:child_process');
    const fs = require('node:fs');
    const names = ${JSON.stringify(Object.keys(FILES))};
    for (const name of [...names, 'node_modules/tool/cli.js']) fs.chmodSync(name, 0o755);
    fs.mkdirSync('node_modules/.bin');
    fs.symlinkSync('../tool/cli.js', 'node_modules/.bin/tool');
    // Exit status, output and the error's name and message.
    const said = (code, out, err) => {
      const fault = String(err).split('\\n').find((line) => /^\\w*Error\\b/.test(line));
      return code + ' ' + JSON.stringify(out) + (fault === undefined ? '' : ' ' + fault);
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
    for (const name of names)
      runs.push(['execFile node ' + name, (done) => cp.execFile('node', [name, 'a'], callback(done))]);
    // An interpreter by its absolute path: where this machine has it (execPath, not a fixed /usr/bin/node).
    fs.writeFileSync('sb-exec-path', '#!' + process.execPath + '\\n' + ${JSON.stringify(BODY)}, { mode: 0o755 });
    fs.writeFileSync('sb-missing', '#!/no/such/dir/node\\n' + ${JSON.stringify(BODY)}, { mode: 0o755 });
    fs.writeFileSync('sb-noexec', ${JSON.stringify(SB + BODY)}, { mode: 0o644 });
    for (const file of ['sb-noext', 'sb.js', 'sb-exec-path', 'sb-missing', 'sb-noexec'])
      runs.push(['execFile ./' + file, (done) => cp.execFile('./' + file, ['a'], callback(done))]);
    runs.push(
      ['spawn node sb.cjs', (done) => streamed(cp.spawn('node', ['sb.cjs', 'a']), done)],
      ['spawn ./sb-noext', (done) => streamed(cp.spawn('./sb-noext', ['a']), done)],
      ['exec ./sb-noext a', (done) => cp.exec('./sb-noext a', callback(done))],
      ['exec node sb.js a', (done) => cp.exec('node sb.js a', callback(done))],
      ['fork sb.js', (done) => streamed(cp.fork('sb.js', ['a'], { silent: true }), done)],
      ['fork sb-noext', (done) => streamed(cp.fork('sb-noext', ['a'], { silent: true }), done)],
      ['execFile node_modules/.bin/tool', (done) => cp.execFile('node_modules/.bin/tool', ['a'], callback(done))],
      ['promisified execFile ./sb-noext', (done) =>
        require('node:util').promisify(cp.execFile)('./sb-noext', ['a']).then(({ stdout }) => done(said(0, stdout, '')), (e) => done(said(e.code, e.stdout, e.stderr)))],
    );
    (async () => {
      for (const [label, start] of runs) console.log(label, '->', await new Promise(start));
    })();
  `,
};

export default c;
