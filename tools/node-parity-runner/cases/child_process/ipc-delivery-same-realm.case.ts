import type { ParityCase } from '../../src/types.ts';
import { DELIVERY_FILES, deliveryProgram } from './ipc-delivery-program.ts';

export default {
  patchesSharedRealm: true,
  setup: { files: DELIVERY_FILES },
  cwd: '/project',
  code: deliveryProgram(['reader.cjs']),
} satisfies ParityCase;
