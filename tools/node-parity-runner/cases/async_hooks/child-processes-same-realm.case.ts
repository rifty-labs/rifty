import type { ParityCase } from '../../src/types.ts';
import { files, program } from './child-processes.ts';

// `child-processes.case.ts` for the children a page without cross-origin isolation runs itself.
const c: ParityCase = {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: { files },
  code: program,
};

export default c;
