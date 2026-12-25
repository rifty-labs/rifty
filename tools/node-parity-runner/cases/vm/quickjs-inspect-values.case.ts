import type { ParityCase } from '../../src/types.ts';
import { PLAIN, inspectVmValues } from './inspect-values.case.ts';

const c: ParityCase = {
  code: `globalThis.__RIFTY_VM_ENGINE = 'quickjs';\n${inspectVmValues(PLAIN)}`,
};

export default c;
