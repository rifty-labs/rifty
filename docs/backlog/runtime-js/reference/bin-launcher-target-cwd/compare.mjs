import { readFileSync } from 'node:fs';
const [N, M, H] = ['node', 'main', 'head'].map((x) => JSON.parse(readFileSync(`${x}.json`)));
const short = (s) => {
  const [ran, err] = s.split('ERR ');
  return ran || (err ? 'ERR ' : '');
};
const c = { same: 0, fixed: 0, broke: 0, both: 0, foreign: 0, textOnly: 0 };
for (const k of Object.keys(N)) {
  const n = short(N[k]);
  const m = short(M[k]);
  const h = short(H[k]);
  if (H[k].includes('FOREIGN')) {
    c.foreign++;
    console.log('FOREIGN', k, N[k]);
  }
  if (m === n && h === n) {
    c.same++;
    if (M[k] !== H[k]) {
      c.textOnly++;
      console.log('TEXT', k, '\n  N', N[k], '\n  M', M[k], '\n  H', H[k]);
    }
  } else if (h === n) c.fixed++;
  else if (m === n) {
    c.broke++;
    console.log('BROKE', k, '\n  N', N[k], '\n  M', M[k], '\n  H', H[k]);
  } else {
    c.both++;
    if (process.argv[2]) console.log('BOTH', k, '\n  N', N[k], '\n  M', M[k], '\n  H', H[k]);
  }
}
console.log(c, 'main foreign:', Object.values(M).filter((x) => x.includes('FOREIGN')).length);
