import type { ParityCase } from '../../src/types.ts';
import { files, program } from './child-ipc.ts';

// `child-ipc.case.ts` for the children a page without cross-origin isolation runs itself.
const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  drainCapMs: 10_000,
  setup: { files },
  code: program,
};

export default c;
