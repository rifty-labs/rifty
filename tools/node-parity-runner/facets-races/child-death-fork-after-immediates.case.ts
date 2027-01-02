import { forkAfterImmediatesCase } from '../facets/child-death-facets-program.ts';
/**
 * Kind 4 for `fork` after 2 or 4 `setImmediate`: out of the gated facets table, a race of `main`
 * itself. A killed fork's channel end is reported on a host timer 0, which races with the parent's
 * immediates after the child's stdout `'end'`. Node 24.16.0 / `main` 080cf6650b, 55 runs a cell,
 * load 10–50, 2027-01-02:
 * - `fork one end-imm2`: Node `disconnect; end; exit; close; ACT … sig SIGTERM conn false` 50,
 *   `…; ACT pid true … sig null conn false; exit` 5; `main` `end; ACT pid ESRCH … sig null conn true;
 *   disconnect; exit` 54, `end; disconnect; ACT pid ESRCH … sig null conn false; exit` 1.
 * - `fork one end-imm4`: Node 48 / 7, `main` 54 / 1; `fork pair end-imm2`: Node 52 / 3, `main` 55;
 *   `fork pair end-imm4`: Node 48 / 7, `main` 55.
 * Declared here: `main`'s majority, so a red run is its race (or a change). Run it N times:
 * `for i in $(seq 20); do pnpm test:parity '' tools/node-parity-runner/facets-races; done`.
 * Acceptance of a fix: each cell gives one answer; back into the table (`../facets/`).
 */
import type { ParityCase } from '../src/types.ts';

const MAIN =
  'end; ACT pid ESRCH killed false code null sig null conn true chan true; disconnect; exit null SIGTERM; close null SIGTERM';

export default {
  ...forkAfterImmediatesCase(),
  nodeDeclared: (oracle) =>
    oracle.replace(/^(fork \w+ end-imm[24] read) => .*$/gm, `$1 => ${MAIN}`),
} satisfies ParityCase;
