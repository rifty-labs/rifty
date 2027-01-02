/**
 * Random graphs around a name two `export *` dispute: `m3` disputes `x`, `m4` is `export *` of it and of
 * `m2`, `m5` a side-effect import of `m4`, `m6` mostly a namespace of it, `m7` asks it for `x`; the rest
 * is random. Loads in turn; `atOnce`: some start together, `a+b`. `!`: by `require()`.
 */
export function graphs({ seed, count, deep, atOnce }) {
  const random = (from) => {
    let state = from >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
  };
  const rnd = random(seed);
  // Of its own: the graphs and loads of a seed are the same with and without `atOnce`.
  const joins = random(seed + 7919);
  const upTo = (n) => Math.floor(rnd() * n);
  const pick = (list) => list[upTo(list.length)];
  const star = (name) => `export * from './${name}.mjs';`;
  /** @type {Record<string, string>} */
  const files = {};
  const programs = [];
  for (let c = 0; c < count; c++) {
    const n = 10 + upTo(5);
    const circles = rnd() < 0.25;
    const waits = rnd() < 0.2;
    const put = (name, lines) => {
      files[`c${c}/${name}.mjs`] = `${lines}\n`;
    };
    put('m0', "export const x = 'x0', y = 'y0';");
    put('m1', "export const x = 'x1';");
    put('m2', `export const x = 'x2';${waits ? ' await 0;' : ''}`);
    const dispute = `${star('m0')} ${star('m1')}`;
    // The dispute up to two modules further down, or hidden on the way by an export of one's own.
    const down = deep ? upTo(3) : 0;
    for (let q = 0; q < down; q++) {
      const own = q && rnd() < 0.2 ? " export { x } from './m1.mjs';" : '';
      const all = q && rnd() < 0.3 ? " export * as all from './m0.mjs';" : '';
      put(`q${q}`, q ? `${star(`q${q - 1}`)}${own}${all}` : dispute);
    }
    const back = down && circles && rnd() < 0.5 ? ` ${star('m4')}` : '';
    put('m3', down ? `${star(`q${down - 1}`)}${back}` : dispute);
    const both = pick([`${star('m3')} ${star('m2')}`, `${star('m2')} ${star('m3')}`]);
    put('m4', `${both}${circles ? ` ${star('m5')}` : ''}`);
    put('m5', "import './m4.mjs';");
    const namespace = ["import * as ns from './m4.mjs';", "export * as ns from './m4.mjs';"];
    put('m6', pick([...namespace, `${star('m4')} import './m5.mjs';`]));
    const asks = ["import { x } from './m4.mjs'; export const g = x;"];
    put('m7', pick([...asks, "export { x as z } from './m4.mjs';"]));
    for (let i = 8; i < n; i++) {
      const lines = [];
      let named = false;
      const barrel = () => `'./m${3 + upTo(Math.min(i, 7) - 3)}.mjs'`;
      const any = () => `'./m${3 + upTo((circles && rnd() < 0.3 ? n : i) - 3)}.mjs'`;
      for (let j = 0, k = 1 + upTo(3); j < k; j++) {
        const kind = rnd();
        if (kind < 0.22) lines.push(`export * from ${any()};`);
        else if (kind < 0.37) lines.push(`import * as ns${j} from ${any()};`);
        else if (kind < 0.43) lines.push(`export * as n${j} from ${any()};`);
        else if (kind < 0.68) lines.push(`import ${any()};`);
        else if (kind < 0.9) {
          const read = `(() => { try { return l${j} } catch { return 'tdz' } })()`;
          const name = rnd() < 0.8 ? 'x' : 'y';
          lines.push(`import { ${name} as l${j} } from ${barrel()}; export const g${j} = ${read};`);
        } else if (!named) {
          named = true;
          lines.push(`export { x${rnd() < 0.5 ? ` as z${i}` : ''} } from ${barrel()};`);
        }
      }
      if (rnd() < 0.05) lines.push("import { nope } from './m0.mjs';");
      put(`m${i}`, lines.join('\n'));
    }
    const loads = rnd() < 0.5 ? [rnd() < 0.3 ? '!m5' : 'm5'] : [];
    const requires = rnd() < 0.3;
    for (let k = 3 + upTo(5); k; k--)
      loads.push(`${requires && rnd() < 0.5 ? '!' : ''}m${3 + upTo(n - 3)}`);
    const steps = [];
    for (const load of loads) {
      if (atOnce && steps.length && joins() < 0.5) steps.push(`${steps.pop()}+${load}`);
      else steps.push(load);
    }
    programs.push({ name: `${seed}/${c}`, dir: `c${c}`, steps });
  }
  return { files, programs };
}
