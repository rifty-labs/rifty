import type { ParityCase } from '../src/types.ts';
import { declared } from './child-death-facets-declared.ts';
import { facetsCase } from './child-death-facets-program.ts';

// A child's death seen by its parent: `fork`, scenario `pair` (`child-death-facets-program.ts`).
export default {
  ...facetsCase('fork', 'pair'),
  nodeDeclared: declared(/^fork pair (before|micro|imm|exit|after) /),
} satisfies ParityCase;
