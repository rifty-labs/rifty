import type { ParityCase } from '../src/types.ts';
import { declared } from './child-death-facets-declared.ts';
import { facetsCase } from './child-death-facets-program.ts';

// A child's death seen by its parent: `spawn`, scenario `helper` (`child-death-facets-program.ts`).
export default {
  ...facetsCase('spawn', 'helper'),
  nodeDeclared: declared(/^spawn helper (before|micro|imm|exit|after) /),
} satisfies ParityCase;
