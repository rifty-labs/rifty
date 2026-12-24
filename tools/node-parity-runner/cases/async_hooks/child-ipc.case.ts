import type { ParityCase } from '../../src/types.ts';
import { files, program } from './child-ipc.ts';

// A fork's channel: a message runs in the store of the start, one that waited for a listener in that
// listener's, a callback and the own `disconnect()` in the caller's. Here each child has a Worker of its own.
const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 2,
  patchesSharedRealm: true,
  cwd: '/project',
  setup: { files },
  code: program,
};

export default c;
