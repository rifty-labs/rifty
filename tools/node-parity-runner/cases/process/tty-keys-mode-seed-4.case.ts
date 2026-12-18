import { modeDifferentialCase } from '../../src/tty-keys-differential.ts';

/** Generated keys across raw/cooked switches vs Node's PTY (seed 4, ends with INTR). */
export default modeDifferentialCase(4, 5, true);
