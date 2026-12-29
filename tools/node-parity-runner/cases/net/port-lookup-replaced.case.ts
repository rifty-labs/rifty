import type { ParityCase } from '../../src/types.ts';
import { REPLACED } from './connect-replaced.ts';
import plain from './port-lookup.case.ts';

// A client that resolves names itself, behind a `connect` of the program's own (ADR-0709).
export default {
  ...plain,
  patchesSharedRealm: true,
  code: REPLACED + plain.code,
} satisfies ParityCase;
