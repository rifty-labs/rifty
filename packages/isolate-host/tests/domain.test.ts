/** `node:domain` in the isolate guest, whose bundle holds `node-domain.js` and whose host tells rejections by a copy of the reason: as `node -e`. */
import { describe, expect, it } from 'vitest';
import rejections from '../../../tools/node-parity-runner/cases/domain/rejections.case.ts';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

describe('node:domain: the isolate equals node -e', () => {
  // Not the random programs: isolated-vm tells a rejection a task later, behind what they do next.
  const programs = Object.entries(rejections.setup?.files ?? {});
  it.each(programs.filter(([name]) => name.endsWith('.js')))(
    '%s',
    { timeout: 60_000 },
    async (_name, program) => {
      const node = await nodeEval(program as string);
      const guest = await runCode(program as string);
      expect({ stdout: guest.stdout, exitCode: guest.exitCode }).toEqual({
        stdout: node.stdout,
        exitCode: node.code,
      });
    },
  );
});
