import type { ParityCase } from '../src/types.ts';
import { declared } from './child-death-facets-declared.ts';
import { facetsCase } from './child-death-facets-program.ts';

// A child's death seen by its parent: `spawn`, scenario `one` (`child-death-facets-program.ts`).
export default {
  ...facetsCase('spawn', 'one'),
  nodeDeclared: declared(/^spawn one (before|micro|imm|exit|after) /),
} satisfies ParityCase;
