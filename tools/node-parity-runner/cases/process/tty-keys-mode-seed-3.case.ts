import { modeDifferentialCase } from '../../src/tty-keys-differential.ts';

/** Generated keys across raw/cooked switches vs Node's PTY (seed 3). */
export default modeDifferentialCase(3, 5, false);
