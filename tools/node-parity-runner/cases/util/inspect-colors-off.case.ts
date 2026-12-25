import type { ParityCase } from '../../src/types.ts';
import { INSPECT_COLOR_CWD, INSPECT_COLOR_VALUES } from './inspect-colors-values.ts';

/** The colour table with colours off or absent: plain output as Node's (and as before colours). */
const c: ParityCase = {
  cwd: INSPECT_COLOR_CWD,
  code: `${INSPECT_COLOR_VALUES}
    for (const [label, value] of Object.entries(values)) {
      show(label, util.inspect(value));
      show(label, util.inspect(value, { colors: false }));
    }
    show('depth0', util.inspect({ a: { b: 1 }, l: [[1]] }, { depth: 0 }));
    show('getters', util.inspect({ get n() { return null; }, get v() { return 2; } }, { getters: true }));
  `,
  // JS cannot read a promise's state (compat process.md `util.inspect`).
  nodeDeclared: (stdout) => stdout.replaceAll('<pending>', '<state unknown>'),
};

export default c;
