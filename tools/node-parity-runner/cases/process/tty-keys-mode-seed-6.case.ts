import { modeDifferentialCase } from '../../src/tty-keys-differential.ts';

/** Generated keys across raw/cooked switches vs Node's PTY (seed 6, ends with INTR). */
export default modeDifferentialCase(6, 5, true);
