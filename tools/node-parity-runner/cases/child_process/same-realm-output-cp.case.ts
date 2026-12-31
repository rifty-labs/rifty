import type { ParityCase } from '../../src/types.ts';
import {
  cpChildOutput,
  cpChildOutputNode,
  cpChildOutputRifty,
} from '../fs/cp-replaced-fd-program.ts';

/** `fs.fstat(1)` of a same-realm child after a `cp` over its stdout; the Worker child's: `fstat-stdio.spec.ts`. */
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  code: cpChildOutput,
  // Pinned: runtime-js/fs-cp-replaced-file-identity.
  nodeDeclared(stdout) {
    if (stdout !== cpChildOutputNode) throw new Error(`Node is not as recorded: ${stdout}`);
    return cpChildOutputRifty;
  },
} satisfies ParityCase;
