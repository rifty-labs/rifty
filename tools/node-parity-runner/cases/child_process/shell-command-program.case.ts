import type { ParityCase } from '../../src/types.ts';

/**
 * A command the machine has (`git`, `ls`, `cat`, `env` …) started as a program, with no shell
 * between: `spawn('git', args)`, `execFile`. Its arguments arrive as given: no quote, glob, `$` or
 * operator in them means anything.
 */
export default {
  setup: {
    files: {
      'project/a.txt': 'alpha\n',
      'project/two words.txt': 'two\n',
      'project/sub/marker.txt': 'here\n',
      'project/self': '#!/usr/bin/env cat\nthe file itself\n',
      'project/node_modules/.bin/tool': '#!/usr/bin/env node\n',
    },
  },
  cwd: '/project',
  code: `
const cp = require('node:child_process');
const fs = require('node:fs');
fs.chmodSync('self', 0o755);
fs.chmodSync('node_modules/.bin/tool', 0o755);
fs.mkdirSync('nested/dir', { recursive: true });
fs.symlinkSync('nested/dir', 'linked');
const run = (file, args, options = {}, input) => new Promise((resolve) => {
  const child = cp.spawn(file, args, options);
  let out = '';
  let err = '';
  child.stdout?.on('data', (d) => { out += d; });
  child.stderr?.on('data', (d) => { err += d; });
  child.on('error', (e) => resolve({ error: e.code }));
  child.on('close', (code, signal) => resolve({ code, signal, out, err: err !== '' }));
  if (input !== undefined) child.stdin.end(input);
});
const git = (...args) => run('git', args, {
  env: {
    PATH: process.env.PATH, HOME: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid',
  },
});
(async () => {
  const show = (name, result) => console.log(name, JSON.stringify(result));
  show('cat', await run('cat', ['two words.txt', 'a.txt']));
  show('literal', await run('echo', ['*.txt', '$HOME', "it's", '"q"', 'a && b', '> out', '']));
  show('newline', await run('printf', ['%s|', 'one\\ntwo', '']));
  show('no file made', fs.existsSync('out'));
  show('stdin', await run('cat', [], {}, 'piped'));
  show('stdin twice', await run('cat', ['-', 'a.txt', '-'], {}, 'piped'));
  show('answers while stdin is open', await new Promise((resolve) => {
    const child = cp.spawn('cat');
    child.stdout.once('data', (d) => { resolve(String(d)); child.stdin.end(); });
    child.stdin.write('line');
    setTimeout(() => { resolve('nothing before the end'); child.stdin.end(); }, 5000).unref();
  }));
  show('cwd', await run('cat', ['marker.txt'], { cwd: 'sub' }));
  show('path', await run('/bin/ls', ['sub']));
  show('true', await run('true', []));
  show('false', await run('false', []));
  show('missing operand', (await run('ls', ['no-such-file'])).err);
  show('env', await run('env', ['node', '-p', 'process.argv.length'], {}));
  // The environment as given: a shell would set its own IFS.
  show('env as given', (await run('/usr/bin/env', [], { env: { IFS: 'x', 'a-b': '$HOME' } })).out.split('\\n').sort());
  show('shebang', await run('./self', []));
  show('ignored output', await run('ls', [], { stdio: 'ignore' }));
  show('not on PATH', await run('ls', [], { env: { PATH: '/nowhere' } }));
  // Found: the status alone, a machine's own programs live where it put them.
  const which = async (name, PATH) =>
    (await run('/usr/bin/which', [name], { env: { PATH } })).code;
  show('which', [
    await which('cat', '/usr/bin:/bin'), await which('cat', '/nowhere'), await which('cd', '/usr/bin:/bin'),
    await which('tool', '/usr/bin:/bin'), await which('tool', 'node_modules/.bin:/usr/bin:/bin'),
  ]);
  show('cwd through a link', (await run('pwd', [], { cwd: 'linked' })).out.endsWith('/nested/dir\\n'));
  show('outside', (await git('status', '--porcelain')).code);
  show('init', (await git('init')).code);
  show('config', await git('config', 'core.hooksPath', '.husky/_'));
  show('config get', await git('config', 'core.hooksPath'));
  show('add', await git('add', 'a.txt', 'two words.txt'));
  show('staged', await git('diff', '--cached', '--name-only'));
  show('commit', (await git('commit', '-m', 'first "commit" $HOME')).code);
  show('log', await git('log', '--format=%s'));
  await new Promise((resolve) => cp.execFile('git', ['log', '--format=%s'], (error, stdout, stderr) => {
    show('execFile', [error, stdout, stderr]);
    resolve();
  }));
  await new Promise((resolve) => cp.execFile('git', ['no-such-verb'], (error) => {
    show('execFile fails', [error.code === 0, error.cmd]);
    resolve();
  }));
  // The repository a linked cwd is in: the one that holds its target.
  await run('git', ['init'], { cwd: 'nested' });
  await run('git', ['config', 'link.owner', 'nested'], { cwd: 'linked' });
  await run('sh', ['-c', 'cd linked && git config link.sh nested']);
  show('repository through a link', [
    (await run('git', ['config', 'link.owner'], { cwd: 'nested' })).out, (await git('config', 'link.owner')).out,
    (await run('git', ['config', 'link.sh'], { cwd: 'nested' })).out, (await git('config', 'link.sh')).out,
  ]);
  show('through sh', await run('sh', ['-c', 'git log --format=%s && git config core.hooksPath']));
})();
`,
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
} satisfies ParityCase;
