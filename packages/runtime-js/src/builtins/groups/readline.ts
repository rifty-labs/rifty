import { type BuiltinGroup, registerReadLines } from '@riftydev/io';
import { nodeReadline } from '../readline.ts';

/**
 * `node:readline`, `node:readline/promises`: Node's lib/readline (ADR-0580), and the `Interface` base's
 * `FileHandle.readLines` makes. Without it a realm carries none of it; its absence (`readlineAbsent`)
 * names the 'readline' capability.
 */
export const readlineBuiltins: BuiltinGroup = {
  capability: 'readline',
  builtins: {
    readline: () => nodeReadline('readline'),
    'readline/promises': () => nodeReadline('readline/promises'),
  },
  install() {
    registerReadLines(
      () =>
        nodeReadline('internal/readline/interface').Interface as new (
          options: object,
        ) => object,
    );
  },
};
