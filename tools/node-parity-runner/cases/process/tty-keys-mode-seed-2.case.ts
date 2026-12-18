import { modeDifferentialCase } from '../../src/tty-keys-differential.ts';

/** Generated keys across raw/cooked switches vs Node's PTY (seed 2, ends with INTR). */
export default modeDifferentialCase(2, 5, true);
