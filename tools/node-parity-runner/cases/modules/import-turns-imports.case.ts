import type { ParityCase } from '../../src/types.ts';
import { importTurnsCase } from './import-turns-programs.ts';

/** Several `import()`s over one module that is linked and not run yet, and a process that ends there. */
const programs: Record<string, string> = {
  last: 'console.log("end"); exits(); import("./m.mjs");',
  'exit-now': 'exits(); import("./m.mjs"); process.exit(3);',
};
for (const turn of [0, 1, 2, 3, 4])
  programs[`second-${turn}`] = `ask("1", "./m.mjs"); await turns(${turn}); ask("2", "./m.mjs");`;
for (const turn of [1, 2, 3, 4, 6])
  programs[`exit-${turn}`] = `exits(); ask("m", "./m.mjs"); await turns(${turn}); process.exit(3);`;
for (const dep of ['m', 'bad', 'tla', 'tla-bad']) {
  programs[`shared-${dep}`] = `ask("a", "./a-${dep}.mjs"); ask("b", "./b-${dep}.mjs");`;
  programs[`later-${dep}`] =
    `ask("a", "./a-${dep}.mjs"); await turns(2); ask("b", "./b-${dep}.mjs");`;
  // The two answers come in the reverse order for a late failure (backlog).
  if (dep !== 'tla-bad')
    programs[`first-${dep}`] =
      `ask("dep", "./${dep}.mjs"); await turns(1); ask("a", "./a-${dep}.mjs");`;
}

export default importTurnsCase(programs) satisfies ParityCase;
