import type { ParityCase } from '../src/types.ts';
import { declared } from './child-death-facets-declared.ts';
import { membersCase } from './child-death-facets-program.ts';

// The list is closed: a public member or event of `ChildProcess` no row judges reds here.
export default {
  ...membersCase(),
  nodeDeclared: declared(/^members /),
} satisfies ParityCase;
