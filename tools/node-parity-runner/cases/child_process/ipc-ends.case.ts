import type { ParityCase } from '../../src/types.ts';
import { AFTER_KILL, DELIVERY_FILES, PIPE_ENDS, endsProgram } from './ipc-delivery-program.ts';

export default {
  setup: { files: DELIVERY_FILES },
  cwd: '/project',
  code: endsProgram(PIPE_ENDS + AFTER_KILL),
  kind: 'child-worker',
  expectedPhysicalWorkers: 10,
} satisfies ParityCase;
