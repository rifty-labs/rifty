import { expect, it } from 'vitest';
import { runInNode } from '../../src/run-in-node.ts';
import { runInRifty } from '../../src/run-in-rifty.ts';
import { expectedDirect, npmDirect } from './npm-direct.ts';

it('npm direct HTTP carries 15 concurrent bodies, metadata and the original tarball, and releases a queued request on cancellation', async () => {
  const { code, files } = npmDirect();
  const program = { kind: 'http' as const, code, setup: { files }, drainCapMs: 20_000 };
  const node = await runInNode(program, { timeoutMs: 30_000 });
  expect(node.trim()).toBe(expectedDirect);
  expect((await runInRifty(program)).trim()).toBe(node.trim());
}, 60_000);
