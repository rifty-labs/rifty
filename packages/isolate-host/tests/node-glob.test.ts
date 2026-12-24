/** `fs.glob` and `path.matchesGlob` in the isolate guest, whose bundle holds `node-glob.js`: as `node -e`. */
import { describe, expect, it } from 'vitest';
import globForms from '../../../tools/node-parity-runner/cases/fs/glob-forms.case.ts';
import globRandom from '../../../tools/node-parity-runner/cases/fs/glob-random.case.ts';
import matchesGlob from '../../../tools/node-parity-runner/cases/path/matches-glob.case.ts';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

describe('glob: the isolate equals node -e', () => {
  it.each([
    ['fs/glob-forms', globForms],
    ['fs/glob-random', globRandom],
    ['path/matches-glob', matchesGlob],
  ])('%s', { timeout: 60_000 }, async (_name, { code }) => {
    const node = await nodeEval(code);
    const guest = await runCode(code);
    expect({ stdout: guest.stdout, exitCode: guest.exitCode }).toEqual({
      stdout: node.stdout,
      exitCode: node.code,
    });
  });
});
