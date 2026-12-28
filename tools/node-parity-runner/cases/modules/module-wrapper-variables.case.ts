import type { ParityCase } from '../../src/types.ts';
import { RUN_NODE } from '../child_process/node-command-line-program.ts';
import { MODULE_WRAPPER_FILES } from './loader-gap-programs.ts';

/** A file's own variables read and written through text added to `Module.wrapper`, as rewire does. */
export default {
  kind: 'child-worker',
  cwd: '/project',
  expectedPhysicalWorkers: 1,
  setup: {
    files: Object.fromEntries(
      Object.entries(MODULE_WRAPPER_FILES).map(([name, text]) => [`project/${name}`, text]),
    ),
  },
  code: `${RUN_NODE}
run(['main.js']);`,
} satisfies ParityCase;
