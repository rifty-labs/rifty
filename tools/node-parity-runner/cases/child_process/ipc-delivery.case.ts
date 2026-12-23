import type { ParityCase } from '../../src/types.ts';
import { DELIVERY_FILES, deliveryProgram } from './ipc-delivery-program.ts';

export default {
  setup: { files: DELIVERY_FILES },
  cwd: '/project',
  code: deliveryProgram(['reader.cjs', 'reader.mjs']),
  kind: 'child-worker',
  expectedPhysicalWorkers: 23,
} satisfies ParityCase;
