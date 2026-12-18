import { modeDifferentialCase } from '../../src/tty-keys-differential.ts';

/** Generated keys across raw/cooked switches vs Node's PTY (seed 5). */
export default modeDifferentialCase(5, 5, false);
