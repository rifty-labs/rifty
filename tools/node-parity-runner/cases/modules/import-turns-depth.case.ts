import type { ParityCase } from '../../src/types.ts';
import { importTurnsCase } from './import-turns-programs.ts';

/**
 * `require` of a module an `import()` has not instantiated yet: Node takes two turns more per level
 * of static imports (`ModuleJob.#asyncInstantiate`), `ERR_REQUIRE_ESM_RACE_CONDITION` until then.
 */
const programs: Record<string, string> = {};
for (const turn of [3, 4, 5, 6, 7, 8]) {
  // One level, two, two over two imports sharing one module.
  for (const file of ['a-m.mjs', 'c.mjs', 'two.mjs'])
    programs[`${file}-${turn}`] =
      `ask("import", "./${file}"); await turns(${turn}); demand("require", "./${file}");`;
  programs[`dep-${turn}`] =
    `ask("a", "./a-m.mjs"); await turns(${turn}); demand("dep", "./m.mjs");`;
}
const turnsCase = importTurnsCase(programs);

export default {
  ...turnsCase,
  setup: {
    files: {
      ...turnsCase.setup?.files,
      'project/c.mjs': 'import "./a-m.mjs"; console.log("body c"); export const v = "c";',
      'project/two.mjs':
        'import "./a-m.mjs"; import "./b-m.mjs"; console.log("body two"); export const v = "two";',
    },
  },
} satisfies ParityCase;
