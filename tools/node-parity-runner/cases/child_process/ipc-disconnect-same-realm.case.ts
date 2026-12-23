import type { ParityCase } from '../../src/types.ts';
import { DISCONNECT_FILES, disconnectProgram } from './ipc-disconnect-program.ts';

export default {
  patchesSharedRealm: true,
  setup: { files: DISCONNECT_FILES },
  cwd: '/project',
  code: disconnectProgram(['disconnect.cjs']),
} satisfies ParityCase;
