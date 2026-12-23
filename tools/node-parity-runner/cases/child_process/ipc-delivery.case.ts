import type { ParityCase } from '../../src/types.ts';
import { DELIVERY_FILES, KILLED_PIPE, deliveryProgram } from './ipc-delivery-program.ts';

export default {
  setup: { files: DELIVERY_FILES },
  cwd: '/project',
  code: deliveryProgram(['reader.cjs', 'reader.mjs'], KILLED_PIPE),
  kind: 'child-worker',
  expectedPhysicalWorkers: 27,
} satisfies ParityCase;
