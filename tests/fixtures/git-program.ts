/**
 * A release script's calls: `git` and `cat` started as programs, with no shell between. The output
 * is Node 24.16.0's with git 2.53.0 (2026-12-23), the same files in an empty directory.
 */
export const GIT_PROGRAM = `
const { execFile, exec, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const env = { ...process.env,
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' };
(async () => {
  const git = async (...args) => (await run('git', args, { env })).stdout;
  await git('init');
  await git('add', 'note one.txt');
  console.log('staged', JSON.stringify(await git('diff', '--cached', '--name-only')));
  await git('commit', '-m', 'release "1.0" $HOME');
  console.log('log', JSON.stringify(await git('log', '--format=%s')));
  console.log('sh', JSON.stringify((await promisify(exec)('git log --format=%s | cat')).stdout));
  const fs = require('node:fs');
  fs.mkdirSync('.git/hooks', {recursive:true});
  const hook = '.git/hooks/pre-commit';
  fs.writeFileSync(hook, '#!/bin/sh\\nexit 3\\n', {mode:0o755});
  try { await git('commit', '--allow-empty', '-m', 'blocked'); }
  catch (error) { console.log('rejected', String(error.code)); }
  fs.writeFileSync(hook, '#!/bin/sh\\necho fixed >extra; git add extra\\n');
  await git('commit', '--allow-empty', '-m', 'checked');
  console.log('committed', JSON.stringify(await git('show', 'HEAD:extra')));
  fs.writeFileSync('extra','edit\\n');
  fs.writeFileSync(hook, '#!/bin/sh\\ngit diff --cached --name-only; exit 3\\n');
  try { await git('commit', '-am', 'blocked'); }
  catch (error) { console.log('all', JSON.stringify([error.code, error.stderr, await git('show', ':extra')])); }
  fs.writeFileSync(hook, '#!/bin/sh\\necho formatted >extra; git add extra\\n');
  fs.writeFileSync('.git/hooks/prepare-commit-msg', '#!/bin/sh\\necho prepared >>"$1"\\n', {mode:0o755});
  fs.writeFileSync('.git/hooks/commit-msg', '#!/bin/sh\\necho checked >>"$1"\\n', {mode:0o755});
  fs.writeFileSync('.git/hooks/post-commit', '#!/bin/sh\\ngit show :extra\\n', {mode:0o755});
  const made = await run('git', ['commit','-qam','release'], {env});
  console.log('all',JSON.stringify([made.stderr,await git('show','HEAD:extra'),await git('log','-1','--format=%s')]));
  fs.writeFileSync('extra','late\\n');
  fs.writeFileSync(hook, '#!/bin/sh\\ntouch .git/started; sleep 5\\n');
  const slow = spawn('git', ['commit','-qam','killed'], {env, stdio:'ignore'});
  const ended = new Promise((resolve) => slow.on('exit', (code, signal) => resolve(signal)));
  while (!fs.existsSync('.git/started')) await new Promise((resolve) => setTimeout(resolve, 20));
  slow.kill();
  const signal = await ended;
  await git('add', 'extra');
  console.log('killed', signal, JSON.stringify([await git('show', ':extra'), await git('log','-1','--format=%s')]));
  const child = spawn('cat', ['note one.txt', '-']);
  child.stdout.on('data', (chunk) => console.log('cat', JSON.stringify(String(chunk))));
  child.on('close', (code) => console.log('close', String(code)));
  child.stdin.end();
})();
`;

export const GIT_PROGRAM_OUTPUT = String.raw`staged "note one.txt\n"
log "release \"1.0\" $HOME\n"
sh "release \"1.0\" $HOME\n"
rejected 1
committed "fixed\n"
all [1,"extra\n","fixed\n"]
all ["formatted\n","formatted\n","release prepared checked\n"]
killed SIGTERM ["late\n","release prepared checked\n"]
cat "note\n"
close 0
`;
