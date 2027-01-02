import type { ParityCase } from '../src/types.ts';
import { declared } from './child-death-facets-declared.ts';
import { membersCase } from './child-death-facets-program.ts';

// The list is closed: a public member of rifty's `ChildProcess` no row judges, or an event of a killed child Node does not emit, reds here.
export default {
  ...membersCase(),
  nodeDeclared: declared(/^members /),
} satisfies ParityCase;
