import type { ParityCase } from '../../src/types.ts';
import { DISCONNECT_FILES, disconnectProgram } from './ipc-disconnect-program.ts';

export default {
  patchesSharedRealm: true,
  // Children with waits of their own, past the default 1 s on a loaded machine.
  drainCapMs: 10_000,
  setup: { files: DISCONNECT_FILES },
  cwd: '/project',
  code: disconnectProgram(['peer.cjs']),
} satisfies ParityCase;
