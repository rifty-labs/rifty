// Prints sass-alias-table.md from the outputs of sass-alias-probe.mts: main, prototypes (a) and (b), the D16 prototype
// (sass-override-twin-prototype.diff), D16 + (a). Nothing typed by hand.
// Run from the repo root: node docs/backlog/npm-client/reference/sass-alias-table.mjs > docs/backlog/npm-client/reference/sass-alias-table.md
import { readFileSync } from 'node:fs';

const here = (name) => new URL(name, import.meta.url);
const RULE = (what) => [`control, no alias: ${what}`, 'yes'];
const WHERE = {
  F0: ['control: no alias, no rules', 'yes'],
  F0b: RULE('sass 1.99.0 in deps'),
  F1: RULE('nested pin'),
  F2: RULE('top-level pin'),
  F3: RULE('pin under another parent'),
  F4: RULE('nested pin + sass 1.99.0 in deps'),
  F5: RULE('nested pin + sass ^1.90.0 in deps'),
  F6: RULE('$sass + sass 1.99.0 in deps'),
  F7: RULE('nested $sass + sass 1.99.0 in deps'),
  F8: RULE('intermediate key'),
  F8b: RULE('top-level pin + intermediate key'),
  F9: RULE('nested pin, sass-embedded through a dependency'),
  F10: RULE('nested pin under sass-embedded@1.100.0'),
  F11: RULE('nested pin + another sass consumer'),
  F12: ['overrides', 'yes (devDependencies)'],
  F12b: ['overrides', 'yes (dependencies)'],
  W1: ['overrides (opensubsonic)', 'yes'],
  W2: ['overrides (Interlisp)', 'yes'],
  F12f: ['overrides', 'no (a dependency asks for sass)'],
  F12d: ['dependencies', 'yes'],
  F12e: ['dependencies', 'no'],
  F12g: ['dependencies', 'no (a dependency asks for sass-embedded)'],
  F12c: ['under the fallback packages', 'yes'],
};
const short = (text) =>
  text
    .replace(
      'npm: install failed: shadow substitution acquisition coordinates drifted',
      'TypeError drifted',
    )
    .replace(
      /npm: install failed: Not implemented: npm-client\.twin-name-taken \([^)]*\)/,
      'NIE twin-name-taken',
    )
    .replace(
      /npm: install failed: Not implemented: npm-client\.twin-placement \([^)]*\)/,
      'NIE twin-placement',
    );
function read(name) {
  const rows = {};
  let id;
  for (const line of readFileSync(here(name), 'utf8').split('\nOutput of')[0].split('\n')) {
    const head = /^([FW]\d+\w*) /.exec(line);
    if (head) {
      id = head[1];
      rows[id] = {};
      continue;
    }
    const npm = /^ {2}npm: install ok, lock (.*); npm ci (.*); require (.*)$/.exec(line);
    if (npm) Object.assign(rows[id], { npmRequire: npm[3] });
    const own =
      /^ {2}rifty coi: over its own lock: npm install (.*?)(?:, lock \w+)?; npm ci (.*)$/.exec(
        line,
      );
    if (own) Object.assign(rows[id], { again: own[1], ownCi: own[2] });
    const fresh =
      /^ {2}rifty coi: npm install (ok|exit 1 \(.*?\)), lock .*, require (.*); host npm ci on that lock (.*)$/.exec(
        line,
      );
    if (fresh)
      Object.assign(rows[id], { fresh: short(fresh[1]), require: fresh[2], hostCi: fresh[3] });
    const over =
      /^ {2}rifty coi: over npm's lock: npm install (ok|exit 1 \(.*?\)), lock .*?; npm ci (.*)$/.exec(
        line,
      );
    if (over) Object.assign(rows[id], { over: short(over[1]), npmCi: short(over[2]) });
    // COI = no-COI is asserted by reading both and comparing.
    const tier = /^ {2}rifty (coi|no-coi): (.*)$/.exec(line);
    if (tier) rows[id][tier[1]] = [...(rows[id][tier[1]] ?? []), tier[2]];
  }
  for (const [form, row] of Object.entries(rows))
    if (JSON.stringify(row.coi) !== JSON.stringify(row['no-coi']))
      throw new Error(`${name} ${form}: COI ≠ no-COI`);
  return rows;
}
const runs = {
  main: read('sass-alias-probe.out'),
  '(a)': read('sass-alias-probe-a.out'),
  '(b)': read('sass-alias-probe-b.out'),
  D16: read('sass-alias-probe-d16.out'),
  'D16+(a)': read('sass-alias-probe-d16-a.out'),
};
const COMMANDS = [
  ['fresh', 'fresh: npm install'],
  ['again', 'fresh → repeated npm install'],
  ['ownCi', "npm ci on rifty's lock"],
  ['hostCi', "host npm ci on rifty's lock"],
  ['over', "npm install over npm's lock"],
  ['npmCi', "npm ci on npm's lock"],
];
console.log(
  '# The alias `sass` → `npm:sass-embedded@…`, npm 11.21.3 against rifty (COI = no-COI, checked)\n',
);
console.log(
  'npm itself: install and `npm ci` ok in every form. "-": no rifty lock to run it on. F0–F11 (rules for `sass`, no alias): the forms of sass-override-twin-table.md, here as controls.\n',
);
for (const [key, title] of COMMANDS) {
  console.log(`## ${title}\n`);
  console.log(`| form | alias in | sass-embedded beside | ${Object.keys(runs).join(' | ')} |`);
  console.log(
    `| --- | --- | --- | ${Object.keys(runs)
      .map(() => '---')
      .join(' | ')} |`,
  );
  for (const [form, [where, beside]] of Object.entries(WHERE))
    console.log(
      `| ${form} | ${where} | ${beside} | ${Object.values(runs)
        .map((r) => r[form]?.[key] ?? '?')
        .join(' | ')} |`,
    );
  console.log();
}
console.log(
  "## what `require('sass')` finds after a fresh install (package.json read, no code run)\n",
);
console.log(`| form | npm | ${Object.keys(runs).join(' | ')} |`);
console.log(
  `| --- | --- | ${Object.keys(runs)
    .map(() => '---')
    .join(' | ')} |`,
);
for (const form of Object.keys(WHERE))
  console.log(
    `| ${form} | ${runs.main[form].npmRequire} | ${Object.values(runs)
      .map((r) => (r[form].fresh === 'ok' ? r[form].require : '-'))
      .join(' | ')} |`,
  );
const worse = (base, other) =>
  Object.keys(WHERE).flatMap((form) =>
    COMMANDS.flatMap(([key]) =>
      base[form][key] === 'ok' && other[form][key] !== 'ok' ? [`${form} ${key}`] : [],
    ),
  );
console.log('\n## ok on main, not ok here');
for (const name of ['(a)', '(b)', 'D16', 'D16+(a)'])
  console.log(
    `- ${name}: ${worse(runs.main, runs[name]).length} ${JSON.stringify(worse(runs.main, runs[name]))}`,
  );
/** Outcome without the error's text: ok, exit code, or "-". */
const outcome = (value) => (value ?? '?').replace(/ \(.*\)$/, '');
const changed = (base, other) =>
  Object.keys(WHERE).flatMap((form) =>
    COMMANDS.flatMap(([key]) =>
      outcome(base[form][key]) !== outcome(other[form][key]) ? [`${form} ${key}`] : [],
    ),
  );
console.log('\n## outcome other than main (error text aside)');
for (const name of ['(a)', '(b)', 'D16', 'D16+(a)'])
  console.log(
    `- ${name}: ${changed(runs.main, runs[name]).length} ${JSON.stringify(changed(runs.main, runs[name]))}`,
  );
