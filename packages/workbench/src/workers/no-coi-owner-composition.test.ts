import { NotImplementedError } from '@riftydev/io';
import { describe, expect, it } from 'vitest';
import { refusal } from './no-coi-owner-composition.ts';

describe('refusal (ADR-0622)', () => {
  it.each([
    [
      'install',
      'sandbox.toolchain.install',
      "Not implemented: sandbox.toolchain.install (npm install is not in this sandbox: add the 'npm-install' capability)",
    ],
    [
      'command',
      'sandbox.project.run',
      "Not implemented: sandbox.project.run (the shell is not in this sandbox: add the 'shell' capability)",
    ],
    [
      'start-bin',
      'sandbox.toolchain.startBin',
      "Not implemented: sandbox.toolchain.startBin (the network is not in this sandbox: add the 'net' capability)",
    ],
    [
      'preview-routing',
      'sandbox.toolchain.startBin',
      "Not implemented: sandbox.toolchain.startBin (the service worker's preview routing is not in this sandbox: add the 'net' capability)",
    ],
  ] as const)('names the feature and the capability of %s', (op, feature, message) => {
    const error = refusal(op);
    expect(error).toBeInstanceOf(NotImplementedError);
    expect(error).toMatchObject({ name: 'NotImplementedError', feature, message });
  });
});
