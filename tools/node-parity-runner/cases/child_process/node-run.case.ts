import type { ParityCase } from '../../src/types.ts';

const show = `const { env, argv } = process;
const own = (text) => text && text.replaceAll(process.env.ROOT, '<root>');
console.log(JSON.stringify([argv.slice(2), own(process.cwd()), env.NODE_RUN_SCRIPT_NAME, own(env.NODE_RUN_PACKAGE_JSON_PATH), own(env.PATH).split(':').filter((dir) => dir.startsWith('<root>'))]));
`;

/** `node --run`: Node's own runner of a package.json script (`src/node_task_runner.cc`). */
export default {
  setup: {
    files: {
      'project/outer/package.json': JSON.stringify({
        scripts: { show: 'node inner/show.js outer' },
      }),
      'project/outer/node_modules/.bin/tool': '#!/bin/sh\necho outer tool "$@"\n',
      'project/outer/inner/package.json': JSON.stringify({
        scripts: {
          show: 'node show.js fixed',
          preshow: 'echo pre',
          postshow: 'echo post',
          tool: 'tool x',
          near: 'near',
          three: 'exit 3',
          killed: 'kill -TERM $$',
          read: 'cat',
          both: 'echo out; echo err >&2',
          number: 5,
          empty: '',
          'with space': 'echo named',
        },
      }),
      'project/outer/inner/show.js': show,
      'project/outer/inner/node_modules/.bin/near': '#!/bin/sh\necho near tool\n',
      'project/outer/inner/deep/none.env': 'FOO=1\n',
      'project/outer/inner/blank/package.json': '',
      'project/broken/package.json': '{"scripts":{"a":"echo a"',
      'project/list/package.json': '[]',
      'project/bare/package.json': '{"name":"bare"}',
      'project/marked/package.json': '\uFEFF{"scripts":{"a":"echo marked"}}',
    },
  },
  cwd: '/project',
  code: `const { spawn } = require('node:child_process');
const { chmodSync, symlinkSync } = require('node:fs');
const root = process.cwd();
symlinkSync('../outer/inner/deep', 'bare/linked');
const PATH = require('node:path').dirname(process.execPath) + ':/usr/bin:/bin';
chmodSync('outer/node_modules/.bin/tool', 0o755);
chmodSync('outer/inner/node_modules/.bin/near', 0o755);
const run = (cwd, args, { input = '', isShown = true, ...more } = {}) => new Promise((resolve) => {
  const child = spawn(process.execPath, args, { cwd: root + '/' + cwd, env: { ...process.env, PATH, ROOT: root, ...more } });
  const said = { stdout: '', stderr: '' };
  for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => { said[name] += text; });
  child.on('close', (code, signal) => {
    const clean = (text) => text.replaceAll(root, '<root>').replaceAll(process.execPath, 'node');
    console.log(JSON.stringify([cwd, args, code, signal, clean(said.stdout), isShown ? clean(said.stderr) : said.stderr !== '']));
    resolve();
  });
  if (input) child.stdin.end(input);
  else child.stdin.end();
  child.stdin.on('error', () => {}); // a refused line has ended by then
});
(async () => {
  const at = 'outer/inner';
  await run(at, ['--run', 'show']);
  await run(at + '/deep', ['--run', 'show']);
  await run(at + '/blank', ['--run', 'show']);
  await run('outer', ['--run', 'show']);
  // Behind the first \`--\` only, wherever it stands.
  await run(at, ['--run', 'show', '--', 'a', 'b c', '', '$HOME', 'a"b', '*', '-', '\\\\', '[x]', 'é', '--', '--env-file=nope']);
  await run(at, ['--run', 'show', 'dropped']);
  await run(at, ['--run=show', 'dropped', '--', 'kept']);
  await run(at, ['--run', 'show', '--', "it's"], { isShown: false });
  await run(at, ['--run', 'tool', '--', 'y']);
  await run(at, ['--run', 'near']);
  // It failed or not: neither the code nor a signal is told.
  await run(at, ['--run', 'three']);
  await run(at, ['--run', 'killed']);
  await run(at, ['--run', 'read'], { input: 'given' });
  await run(at, ['--run', 'both']);
  await run(at, ['--run', 'empty']);
  await run(at, ['--run', 'with space']);
  for (const name of ['nope', 'number', 'toString']) await run(at, ['--run', name]);
  for (const cwd of ['broken', 'list', 'bare', 'marked']) await run(cwd, ['--run', 'a']);
  // The package of the directory itself, not of the link that led there.
  await run('bare/linked', ['--run', 'show']);
  // Before all else a line may ask for, and no preload.
  await run(at, ['--version', '--run', 'near', '-r', './nope.js', '--eval', '1', '--check', '--watch', '--test']);
  await run(at, ['--run', 'nope', '--run', 'near']);
  await run(at, ['--run', 'near', '--bogus']);
  await run(at, ['--run=']);
  await run(at, ['--run']);
  await run(at, ['--run', 'near'], { NODE_OPTIONS: '--run=near' });
  // Its file has to be there, and gives nothing.
  await run(at, ['--env-file=nope.env', '--run', 'near']);
  await run(at, ['--env-file=deep/none.env', '--run', 'show']);
})();`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 28,
} satisfies ParityCase;
