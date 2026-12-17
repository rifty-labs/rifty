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

it('delivers a trusted resource buffer event like Node', async () => {
  const code = `
    performance.setResourceTimingBufferSize(0);
    performance.onresourcetimingbufferfull = event => console.log(event.isTrusted);
    performance.markResourceTiming({}, 'a', 'fetch', global, '');
  `;
  const node = await nodeEval(code);
  expect(node.stdout).toBe('true\n');
  expect(await runCode(code)).toEqual({ stdout: node.stdout, stderr: '', exitCode: 0 });
});
