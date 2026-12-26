import type { ParityCase } from '../../src/types.ts';
import { mainHookCase } from './main-hook-programs.ts';

/** Programs over the turns between an `import()`'s link and its evaluation. */
const PRE = `const turns = async (n) => { for (let i = 0; i < n; i++) await undefined; };
const ask = (tag, file) => import(file).then((ns) => console.log(tag, "ns", ns.v), (e) => console.log(tag, e.code || e.message));
const demand = (tag, file) => { try { console.log(tag, "required", require(file).v); } catch (e) { console.log(tag, e.code || e.message); } };
const exits = () => process.on("exit", (c) => console.log("exit", c));`;

const modules: Record<string, string> = {
  'project/m.mjs': 'console.log("body m"); export const v = 1;',
  'project/typeless.js': 'console.log("body typeless"); export const v = 1;',
  'project/bad.mjs': 'console.log("body bad"); throw new Error("bad");',
  'project/tla.mjs': 'console.log("tla 1"); await 0; console.log("tla 2"); export const v = 2;',
  'project/tla-bad.mjs':
    'console.log("tla 1"); await 0; console.log("tla 2"); throw new Error("late");',
};
for (const dep of ['m', 'bad', 'tla', 'tla-bad'])
  for (const name of ['a', 'b'])
    modules[`project/${name}-${dep}.mjs`] =
      `import "./${dep}.mjs"; console.log("body ${name}"); export const v = "${name}";`;

/** Each program is the body of an async function that starts in the main's own turn. */
export function importTurnsCase(programs: Readonly<Record<string, string>>): ParityCase {
  const files = { ...modules };
  for (const [name, body] of Object.entries(programs))
    files[`project/${name}.cjs`] = `${PRE}\n(async () => { ${body} })();`;
  return mainHookCase(
    Object.keys(programs).map((name) => [`${name}.cjs`]),
    files,
  );
}
