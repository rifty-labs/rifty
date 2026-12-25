import type { ParityCase } from '../../src/types.ts';
import { RANDOM_INSPECT_PROGRAM } from './inspect-random.ts';

/** Random values through a program's `console.log`, `util.inspect` and `util.format`. */
const c: ParityCase = {
  patchesSharedRealm: true, // `Error.stackTraceLimit`
  cwd: '/app', // a stack greys it: at `/` every path
  code: `${RANDOM_INSPECT_PROGRAM}
    const util = require('node:util');
    const attempt = (run) => { try { return run(); } catch (error) { return 'throws ' + error.message; } };
    const random = randomOf(20261224);
    for (let i = 0; i < 400; i++) {
      const value = random.value();
      const options = random.options();
      const threw = attempt(() => console.log(i, value));
      if (threw !== undefined) console.log(i, threw);
      console.log(attempt(() => util.inspect(value, options)));
      console.log(attempt(() => util.format('%s %o %O %d %i %f %j', value, value, value, value, value, value, i)));
      console.log(random.reads.splice(0).join());
    }`,
};

export default c;
