/** `node:domain` in the isolate guest, whose bundle holds `node-domain.js` and whose host tells rejections by a copy of the reason: as `node -e`. */
import { describe, expect, it } from 'vitest';
import { domainProgram } from '../../../tools/node-parity-runner/cases/domain/domain-programs.ts';
import rejections from '../../../tools/node-parity-runner/cases/domain/rejections.case.ts';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

describe('node:domain: the isolate equals node -e', () => {
  const programs = Object.entries(rejections.setup?.files ?? {}).filter(([name]) =>
    name.endsWith('.js'),
  );
  // `apart`: isolated-vm tells a rejection a task later, behind what the program does next.
  const random = [2, 3, 7, 11, 12, 13].map(
    (seed) => [`random ${seed}`, domainProgram(seed, 40, true)] as const,
  );
  it.each([...programs, ...random])('%s', { timeout: 60_000 }, async (_name, program) => {
    const node = await nodeEval(program as string);
    const guest = await runCode(program as string);
    expect({ stdout: guest.stdout, exitCode: guest.exitCode }).toEqual({
      stdout: node.stdout,
      exitCode: node.code,
    });
  });
});
