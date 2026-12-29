/**
 * `gc()` by `v8.setFlagsFromString('--expose-gc')` in the isolate, as in Node (parity `v8/expose-gc`): what is let go is
 * gone when the call returns, what is held stays, and the memory asked for to make V8 collect is no strike
 * against the run's limit.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { runCode } from '../src/index.ts';
import { nodeEval } from './support.ts';

const line = readFileSync(
  new URL('../../../tests/fixtures/expose-gc/line.cjs', import.meta.url),
  'utf8',
);
const after = `
const collect = require('vm').runInNewContext('gc');
for (let i = 0; i < 50; i++) collect();
console.log(Buffer.alloc(16 << 20, 1).reduce((sum, byte) => sum + byte, 0));
`;
const program = `${line}\nrequire('v8').setFlagsFromString('--expose-gc');\n${after}`;

it('collects, and the run goes on', { timeout: 60_000 }, async () => {
  const node = await nodeEval(program);
  expect(node).toMatchObject({ stderr: '', code: 0 });
  expect(await runCode(program)).toMatchObject({ stdout: node.stdout, stderr: '', exitCode: 0 });
});
