/** A verb git runs is never "no git command" in rifty: it answers, or names its gap (A15). */
import { installMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { GIT_VERBS } from '../src/commands/_git-verbs.ts';
import { Shell } from '../src/index.ts';
import { native, newer } from './_host-git.ts';

const GAP = (verb: string) =>
  `git: '${verb}' is not implemented in rifty (browser git subset — see docs/public/compat/git.md)\n`;
/** git's own programs that packages of their own bring: a host may lack them. */
const APART = 'archimport citool cvsexportcommit cvsimport cvsserver gui p4 send-email svn'.split(
  ' ',
);

it('every verb of git is answered or named as a gap; a word git runs nothing for is no command', async () => {
  const listed = native('/', ['--list-cmds=main']).out.split('\n').filter(Boolean);
  expect(listed).toEqual(expect.arrayContaining(['hash-object', 'cat-file', 'update-index']));
  // A verb that comes with the next git is no red: the verdict would hang on the machine.
  const known = listed.filter((verb) => !newer || GIT_VERBS.has(verb));
  const answers: Record<string, { code: number; err: string }> = {};
  for (const verb of new Set([...known, ...APART, ...GIT_VERBS, 'nope'])) {
    installMemoryFs();
    const run = await new Shell({ cwd: '/' }).run(`git ${verb} --no-such-option`);
    answers[verb] = { code: run.exitCode, err: run.stderr };
  }
  const none = Object.keys(answers).filter((verb) =>
    answers[verb]?.err.includes('not a git command'),
  );
  expect(none).toEqual(['nope']);
  expect(answers.nope).toMatchObject({ code: 1 });
  for (const verb of ['hash-object', 'cat-file', 'update-index', 'write-tree', ...APART])
    expect(answers[verb]).toEqual({ code: 128, err: GAP(verb) });
});
