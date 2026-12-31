import { CHILD, PARENT } from '../../../../tests/fixtures/same-realm-stdio-fstat/program.ts';
import type { ParityCase } from '../../src/types.ts';

/** A same-realm child's fds 1 and 2 by each stdio (B08); the browser's: `same-realm-stdio-fstat.spec.ts`. */
export default {
  patchesSharedRealm: true,
  cwd: '/project',
  stdin: [],
  setup: { files: { 'project/child.cjs': CHILD } },
  code: PARENT,
} satisfies ParityCase;
