import type { ParityCase } from '../src/types.ts';
import { declared } from './child-death-facets-declared.ts';
import { betweenCase } from './child-death-facets-program.ts';

// Kinds 4 and 5: what the parent did between its child's death and its `'exit'`.
export default {
  ...betweenCase(),
  nodeDeclared: declared(/^(spawn|fork) (one|pair) end-|^(spawn|fork) helper turns15 /),
} satisfies ParityCase;
