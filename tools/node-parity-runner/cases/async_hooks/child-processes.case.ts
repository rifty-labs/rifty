import type { ParityCase } from '../../src/types.ts';
import { files, program } from './child-processes.ts';

// What a child process tells its parent runs in the store it was started in, not in that of whoever
// listens, writes to it or ends it. Here each child has a Worker of its own.
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 6,
  patchesSharedRealm: true,
  cwd: '/project',
  setup: { files },
  code: program,
};

export default c;
