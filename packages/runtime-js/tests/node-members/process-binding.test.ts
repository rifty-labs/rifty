import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { loadBuiltin } from '../../src/builtins/index.ts';

const files = new URL('../../src/builtins/node-members/generated', import.meta.url);
vi.stubGlobal('__RIFTY_ASSETS_URL', fileURLToPath(files));
afterAll(() => vi.unstubAllGlobals());

describe("process.binding('stream_wrap')", () => {
  // No native stream here reads them: a value a program could write to would lie.
  it.each(['streamBaseState', 'WriteWrap', 'ShutdownWrap'])('refuses the use of %s', (name) => {
    const { binding } = loadBuiltin('process') as unknown as {
      binding(name: string): Record<string, unknown>;
    };
    const wrap = binding('stream_wrap');
    expect(wrap.kReadBytesOrError).toBe(0);
    expect(() => wrap[name]).toThrow(`process.binding.stream_wrap.${name}`);
  });
});
