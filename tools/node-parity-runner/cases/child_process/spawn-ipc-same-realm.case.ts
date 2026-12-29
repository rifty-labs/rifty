import type { ParityCase } from '../../src/types.ts';
import worker from './spawn-ipc.case.ts';

export default {
  patchesSharedRealm: true,
  cwd: worker.cwd,
  setup: worker.setup,
  code: worker.code,
} satisfies ParityCase;
