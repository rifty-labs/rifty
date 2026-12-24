// Records again what live git answers about the histories in `git.json`: `gives` is `git rev-list
// <from> --not <others>`. `node capture.mjs > new.json`, then `biome format`.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const histories = JSON.parse(readFileSync(new URL('./git.json', import.meta.url), 'utf8'));
const cwd = mkdtempSync(join(tmpdir(), 'rifty-histories-'));
const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1', LC_ALL: 'C' };
const git = (args, input = '') => {
  const run = spawnSync('git', args, { cwd, env, input, encoding: 'utf8' });
  if (run.status !== 0) throw new Error(run.stderr);
  return run.stdout.trim();
};
git(['init', '-q']);
const tree = git(['mktree']);
const recorded = histories.map((history) => {
  const ids = [];
  for (const commit of history.commits.split(', ')) {
    const [date, ...parents] = commit.split(' ');
    const who = `T <t@example.com> ${1_700_000_000 + Number(date)} +0000`;
    const lines = [
      `tree ${tree}`,
      ...parents.map((parent) => `parent ${ids[parent]}`),
      `author ${who}\ncommitter ${who}\n\n${ids.length}\n`,
    ];
    ids.push(git(['hash-object', '-t', 'commit', '-w', '--stdin'], lines.join('\n')));
  }
  const others = history.others.split(' ').filter(Boolean);
  const list = git(['rev-list', ids[history.from], '--not', ...others.map((id) => ids[id])]);
  const gives = list.split('\n').filter(Boolean);
  return { ...history, gives: gives.map((id) => ids.indexOf(id)).join(' ') };
});
rmSync(cwd, { recursive: true });
console.log(JSON.stringify(recorded));
