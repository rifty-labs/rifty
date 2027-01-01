// A26, A27, A28 through the Changesets CLI itself, on host Node; its `git` is the host's, then rifty's (changesets-git.mts).
// pnpm exec tsx <this file> <folder>: the folder has the node_modules of tests/registry-locks/nocoi-changesets.
// A26 with rifty does not end: cut after 10 s.
import { spawn } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ID, WORK, host } from './h.mts';

const modules = resolve(process.argv[2] ?? '', 'node_modules');
const version = (name: string) =>
  JSON.parse(readFileSync(join(modules, name, 'package.json'), 'utf8')).version;
console.log(`# @changesets/cli ${version('@changesets/cli')}, git ${version('@changesets/git')}`);
const bin = join(WORK, 'bin');
mkdirSync(bin);
const quoted = [
  process.execPath,
  '--import',
  import.meta.resolve('tsx'),
  fileURLToPath(new URL('./changesets-git.mts', import.meta.url)),
].map((s) => `'${s}'`);
writeFileSync(join(bin, 'git'), `#!/bin/sh\nexec ${quoted.join(' ')} "$@"\n`);
chmodSync(join(bin, 'git'), 0o755);

const NOTE = '---\n"lib-a": patch\n---\n\nfix\n';
const write = (repo: string, name: string, text: string) => {
  mkdirSync(dirname(join(repo, name)), { recursive: true });
  writeFileSync(join(repo, name), text);
};
function repository(name: string) {
  const home = join(WORK, name);
  const repo = join(home, 'up');
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => {
    const { status, stderr } = host(repo, home, args);
    if (status !== 0) throw new Error(`git ${args.join(' ')}: ${stderr}`);
  };
  git('init', '-q', '-b', 'main');
  write(repo, '.gitignore', 'node_modules\n');
  write(repo, 'package.json', '{"name":"root","private":true,"workspaces":["packages/*"]}\n');
  write(repo, 'package-lock.json', '{"name":"root","lockfileVersion":3,"packages":{}}\n');
  write(repo, 'packages/a/package.json', '{"name":"lib-a","version":"1.0.0"}\n');
  const config = { changelog: '@changesets/cli/changelog', commit: false, baseBranch: 'main' };
  write(repo, '.changeset/config.json', JSON.stringify(config));
  git('add', '.');
  return { home, repo, git };
}

async function changeset(repo: string, args: string[], rifty: boolean) {
  symlinkSync(modules, join(repo, 'node_modules'));
  const log = join(WORK, 'log');
  writeFileSync(log, '');
  const PATH = process.env.PATH ?? '';
  const child = spawn(process.execPath, [join(modules, '@changesets/cli/bin.js'), ...args], {
    cwd: repo,
    env: {
      ...process.env,
      ...ID,
      NO_COLOR: '1',
      PATH: rifty ? `${bin}${delimiter}${PATH}` : PATH,
      HOST_PATH: PATH,
      RIFTY_REPO: repo,
      RIFTY_LOG: log,
    },
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let text = '';
  const add = (s: Buffer) => {
    text += s;
  };
  child.stdout.on('data', add);
  child.stderr.on('data', add);
  let cut = false;
  const timer = setTimeout(() => {
    cut = true;
    // Its own process group.
    process.kill(-(child.pid as number), 'SIGKILL');
  }, 10_000);
  const code = await new Promise((done) => child.on('close', done));
  clearTimeout(timer);
  const said = text.split('\n').filter((line) => line.trim() && !line.includes('changeset v'));
  console.log(
    ` git = ${rifty ? 'rifty' : 'host '}: changeset ${args.join(' ')}: ${cut ? 'still running, cut' : `exit ${code}`}`,
  );
  for (const line of said) console.log(`   | ${line}`);
  return readFileSync(log, 'utf8').trim().split('\n');
}
/** The calls of rifty's git that matter here, ids cut. */
const show = (calls: string[], what: string) => {
  for (const call of calls.filter((c) => c.startsWith(what)))
    console.log(`   ${call.replace(/\b([0-9a-f]{7})[0-9a-f]{33}\b/g, '$1')}`);
};

for (const rifty of [false, true]) {
  for (const renames of ['copies', 'true']) {
    console.log(`\n== A27 diff.renames=${renames}`);
    const { repo, git } = repository(`a27-${renames}-${rifty}`);
    git('commit', '-qm', 'base');
    git('config', 'diff.renames', renames);
    git('checkout', '-q', '-b', 'topic');
    write(repo, '.changeset/calm-pens.md', NOTE);
    // A changed file, from which a copy could come.
    write(repo, 'package.json', '{"name":"root","private":true,"workspaces":["packages/a"]}\n');
    git('add', '.');
    git('commit', '-qm', 'note');
    show(await changeset(repo, ['status', '--since=main'], rifty), 'git diff');
  }

  console.log('\n== A28 only the gitlink packages/a/sub changed on topic');
  const link = repository(`a28-${rifty}`);
  const at = (digit: string) => `160000,${digit.repeat(40)},packages/a/sub`;
  link.git('update-index', '--add', '--cacheinfo', at('1'));
  mkdirSync(join(link.repo, 'packages/a/sub'));
  link.git('commit', '-qm', 'base');
  link.git('checkout', '-q', '-b', 'topic');
  link.git('update-index', '--cacheinfo', at('2'));
  link.git('commit', '-qm', 'bump');
  show(await changeset(link.repo, ['status', '--since=main'], rifty), 'git diff');

  for (const capitals of [true, false]) {
    console.log(`\n== A26 .git/shallow ${capitals ? 'in capitals' : 'as written (control)'}`);
    const { home, repo, git } = repository(`a26-${capitals}-${rifty}`);
    write(repo, '.changeset/calm-pens.md', NOTE);
    git('add', '.');
    git('commit', '-qm', 'c1');
    for (const n of ['2', '3']) {
      write(repo, 'f', n);
      git('add', '.');
      git('commit', '-qm', `c${n}`);
    }
    git('clone', '-q', '--depth', '1', `file://${repo}`, join(home, 'r'));
    const file = join(home, 'r/.git/shallow');
    if (capitals) writeFileSync(file, readFileSync(file, 'utf8').toUpperCase());
    const calls = await changeset(join(home, 'r'), ['version'], rifty);
    const fetches = calls.filter((c) => c.startsWith('git fetch'));
    if (rifty)
      console.log(
        `   ${fetches[0]}: ${fetches.length > 1 ? 'more than once' : 'once'}, all the same ${new Set(fetches).size === 1}`,
      );
  }
}
process.exit(0);
