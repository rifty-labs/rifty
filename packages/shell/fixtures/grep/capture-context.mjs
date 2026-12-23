// Records what GNU grep prints as context, over every file of one to four of LINES, its last newline
// there or not, and every option of OPTIONS: the lines that are not UTF-8 and the unterminated last
// line are where its order is easy to get wrong. A case is the marks grep printed (`1:` `2-` `--`;
// `!`: it says the file is binary; `x`: exit 1), without the text of the lines.
// `grep-context.test.ts` builds the same files in the same order.
// On Linux: `node capture-context.mjs > context.json`, then `biome format`. About a minute.
import { spawnSync } from 'node:child_process';

const GREP = process.env.GREP ?? '/usr/bin/grep';
/** latin1 texts. */
const LINES = ['a', 'b', 'a\xe9', '\xe9'];
const OPTIONS = ['-nA1', '-nA2', '-nB1', '-nB2', '-nC1', '-noA1', '-nA1 -m1'].concat([
  '-nvA1',
  '-nvA2',
  '-nvB1',
  '-nvB2',
  '-nvC1',
  '-nvC1 -m1',
]);

const run = (args, input) => {
  const env = { LC_ALL: 'C.UTF-8' };
  const r = spawnSync(GREP, args, { env, argv0: 'grep', input, encoding: 'latin1' });
  if (r.error) throw r.error;
  return r;
};
const recorded = run(['--version'], '').stdout.split('\n')[0];
if (!recorded.includes('GNU grep')) throw new Error(recorded);

const files = [];
for (let texts = [''], n = 0; n < 4; n++) {
  texts = texts.flatMap((text) => LINES.map((line) => `${text}${line}\n`));
  for (const text of texts) files.push(text, text.slice(0, -1));
}
const rows = OPTIONS.map((option) => {
  const cases = files.map((file) => {
    const r = run([...option.split(' '), 'a'], Buffer.from(file, 'latin1'));
    const lines = file.split('\n');
    const marks = r.stdout.split('\n').slice(0, -1);
    const short = marks.map((mark) => {
      const [, number, sign, text] = /^(\d)([:-])(.*)$/.exec(mark) ?? [];
      const whole = option.includes('o') ? 'a' : lines[number - 1];
      if (mark !== '--' && text !== whole) throw new Error(JSON.stringify([option, file, mark]));
      return mark === '--' ? mark : number + sign;
    });
    return short.join('') + (r.stderr === '' ? '' : '!') + (r.status === 0 ? '' : 'x');
  });
  return `    ${JSON.stringify([option, cases.join(' ')])}`;
});
process.stdout.write(
  `{\n  "recorded": ${JSON.stringify(recorded)},\n  "lines": ${JSON.stringify(LINES)},\n` +
    `  "rows": [\n${rows.join(',\n')}\n  ]\n}\n`,
);
