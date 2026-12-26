import type { ParityCase } from '../../src/types.ts';
import { importTurnsCase } from './import-turns-programs.ts';

/** `require` of a module an `import()` has linked and not run yet, or of its dependency or importer. */
const programs: Record<string, string> = {};
for (const turn of [0, 1, 2, 3, 4, 6]) {
  // Node takes two turns more per level of static imports: turns 3 and 4 are not told apart here (backlog).
  const level = turn !== 3 && turn !== 4;
  const files = ['m.mjs', 'typeless.js', 'bad.mjs', ...(level ? ['a-m.mjs'] : [])];
  for (const file of files)
    programs[`${file}-${turn}`] =
      `ask("import", "./${file}"); await turns(${turn}); demand("require", "./${file}");`;
  if (level)
    programs[`dep-${turn}`] =
      `ask("a", "./a-m.mjs"); await turns(${turn}); demand("dep", "./m.mjs");`;
  programs[`over-${turn}`] =
    `ask("dep", "./m.mjs"); await turns(${turn}); demand("a", "./a-m.mjs");`;
}
for (const turn of [1, 4])
  programs[`tla-${turn}`] =
    `ask("import", "./tla.mjs"); await turns(${turn}); demand("require", "./tla.mjs");`;

export default importTurnsCase(programs) satisfies ParityCase;
