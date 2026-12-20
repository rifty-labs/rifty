import { NotImplementedError } from '@riftydev/io';
import type { ToolchainRequest } from '@riftydev/runtime-js/internal';
import { describe, expect, it } from 'vitest';
import { type NoCoiOwnerComposition, compositionRefusal } from './no-coi-owner-composition.ts';

const unused = () => Promise.reject(new Error('not loaded by a refusal check'));
/** Base only: what every composition holds. */
const base = {
  program: unused,
  childEntry: unused,
  savedToolchain: unused,
  snapshotApplication: unused,
} as unknown as NoCoiOwnerComposition;
const full = {
  ...base,
  install: { installer: unused, claims: unused, request: unused },
  projectCommand: unused,
} as unknown as NoCoiOwnerComposition;

const BASE_OPS: ToolchainRequest['op'][] = [
  'open',
  'apply-snapshot',
  'restore',
  'run-bin',
  'start-bin',
  'project-fs',
];

describe('compositionRefusal (ADR-0622)', () => {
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
  ] as const)('refuses %s without its part, by name', (op, feature, message) => {
    const error = compositionRefusal(base, op);
    expect(error).toBeInstanceOf(NotImplementedError);
    expect(error).toMatchObject({ name: 'NotImplementedError', feature, message });
    expect(compositionRefusal(full, op)).toBeUndefined();
  });

  it.each(BASE_OPS)('never refuses the base op %s', (op) => {
    expect(compositionRefusal(base, op)).toBeUndefined();
  });
});
