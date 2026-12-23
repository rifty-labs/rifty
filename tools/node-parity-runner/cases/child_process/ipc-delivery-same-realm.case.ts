import type { ParityCase } from '../../src/types.ts';
import { DELIVERY_FILES, deliveryProgram } from './ipc-delivery-program.ts';

export default {
  patchesSharedRealm: true,
  // Eleven children with waits of their own: 0.5 s idle, past the default 1 s on a loaded machine.
  drainCapMs: 10_000,
  setup: { files: DELIVERY_FILES },
  cwd: '/project',
  code: deliveryProgram(['reader.cjs']),
} satisfies ParityCase;
