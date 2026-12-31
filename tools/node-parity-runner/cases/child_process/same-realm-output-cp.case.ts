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
  // Pinned: runtime-js/fs-cp-replaced-file-identity. Node other than recorded stays a difference.
  nodeDeclared: (stdout) => (stdout === cpChildOutputNode ? cpChildOutputRifty : stdout),
} satisfies ParityCase;
