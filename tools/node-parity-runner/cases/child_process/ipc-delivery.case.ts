import type { ParityCase } from '../../src/types.ts';
import { AFTER_KILL, DELIVERY_FILES, PIPE_ENDS, deliveryProgram } from './ipc-delivery-program.ts';

export default {
  setup: { files: DELIVERY_FILES },
  cwd: '/project',
  code: deliveryProgram(['reader.cjs', 'reader.mjs'], PIPE_ENDS + AFTER_KILL),
  kind: 'child-worker',
  expectedPhysicalWorkers: 31,
} satisfies ParityCase;
