import type { ParityCase } from '../../src/types.ts';
import { RUN_FILES, RUN_FILES_IN_ONE_PROCESS } from './run-files-programs.ts';

export default {
  setup: {
    files: Object.fromEntries(
      Object.entries(RUN_FILES).map(([path, source]) => [`project/${path}`, source]),
    ),
  },
  cwd: '/project',
  code: RUN_FILES_IN_ONE_PROCESS,
  kind: 'child-worker',
  expectedPhysicalWorkers: 10,
} satisfies ParityCase;
