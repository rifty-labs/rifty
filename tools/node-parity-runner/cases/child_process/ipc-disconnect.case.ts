import type { ParityCase } from '../../src/types.ts';
import { DISCONNECT_FILES, disconnectProgram } from './ipc-disconnect-program.ts';

export default {
  setup: { files: DISCONNECT_FILES },
  cwd: '/project',
  code: disconnectProgram(['peer.cjs', 'peer.mjs']),
  kind: 'child-worker',
  expectedPhysicalWorkers: 10,
} satisfies ParityCase;
