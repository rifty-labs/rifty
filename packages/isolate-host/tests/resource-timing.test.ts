import { expect, it } from 'vitest';
import { timingProgram } from '../../../tests/browser-unit/fixtures/resource-timing.ts';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

it('resource timeline matches Node', async () => {
  const node = await nodeEval(timingProgram);
  expect(node.code).toBe(0);
  expect(await runCode(timingProgram)).toEqual({
    stdout: node.stdout,
    stderr: node.stderr,
    exitCode: node.code,
  });
});
