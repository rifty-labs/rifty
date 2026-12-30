/** A verb the host's git runs is never "no git command" in rifty: it answers, or names its gap (A15). */
import { spawnSync } from 'node:child_process';
import { installMemoryFs } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';
import { Shell } from '../src/index.ts';

const GAP = (verb: string) =>
  `git: '${verb}' is not implemented in rifty (browser git subset — see docs/public/compat/git.md)\n`;

it('every verb git lists is answered or named as a gap; a word git runs nothing for is no command', async () => {
  const listed = spawnSync('git', ['--list-cmds=main'], { encoding: 'utf8' }).stdout.split('\n');
  const verbs = listed.filter((verb) => verb !== '');
  expect(verbs).toEqual(expect.arrayContaining(['hash-object', 'cat-file', 'update-index']));
  const answers: Record<string, { code: number; err: string }> = {};
  for (const verb of [...verbs, 'nope']) {
    installMemoryFs();
    const run = await new Shell({ cwd: '/' }).run(`git ${verb} --no-such-option`);
    answers[verb] = { code: run.exitCode, err: run.stderr };
  }
  const none = Object.keys(answers).filter((verb) =>
    answers[verb]?.err.includes('not a git command'),
  );
  expect(none).toEqual(['nope']);
  expect(answers.nope).toMatchObject({ code: 1 });
  for (const verb of ['hash-object', 'cat-file', 'update-index', 'write-tree'])
    expect(answers[verb]).toEqual({ code: 128, err: GAP(verb) });
});
