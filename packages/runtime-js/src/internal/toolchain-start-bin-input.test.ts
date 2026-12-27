import { expect, test } from 'vitest';
import type { ToolchainStartBinRequest } from '../protocol.ts';
import { validateStartBinRequest } from './toolchain-input.ts';

const input = { cwd: '/app', binPath: '/app/node_modules/.bin/dev', args: [], port: 5173 };

test('startBin takes startupTimeoutMs; absent or undefined is the default', () => {
  expect(validateStartBinRequest({ ...input, startupTimeoutMs: 1 }).startupTimeoutMs).toBe(1);
  for (const absent of [input, { ...input, startupTimeoutMs: undefined }])
    expect(validateStartBinRequest(absent as ToolchainStartBinRequest)).toEqual(input);
});

test.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2_147_483_648, '5000', null])(
  'startBin refuses startupTimeoutMs %s as createSandbox does',
  (startupTimeoutMs) => {
    expect(() =>
      validateStartBinRequest({ ...input, startupTimeoutMs } as ToolchainStartBinRequest),
    ).toThrow(new RangeError('startupTimeoutMs must be an integer from 1 through 2147483647'));
  },
);
