import type { ParityCase } from '../../src/types.ts';
import { SNAPSHOTS_IN_ONE_PROCESS, SNAPSHOT_FILES } from './snapshots-programs.ts';

export default {
  setup: {
    files: Object.fromEntries(
      Object.entries(SNAPSHOT_FILES).map(([path, source]) => [`project/${path}`, source]),
    ),
  },
  cwd: '/project',
  code: SNAPSHOTS_IN_ONE_PROCESS,
  // backlog/runtime-js/node-error-code-label
  nodeDeclared: (stdout) => stdout.replaceAll(/Error \[ERR_INVALID_(?:STATE|ARG_TYPE)\]/g, 'Error'),
  kind: 'child-worker',
  expectedPhysicalWorkers: 15,
} satisfies ParityCase;
