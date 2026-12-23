const fs = require('fs');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const timed = async (rounds, gap, change) => {
  const l = [];
  for (let i = 0; i < rounds; i++) {
    const t = performance.now();
    change(i);
    l.push(performance.now() - t);
    await wait(gap);
  }
  const s = [...l].sort((a, b) => a - b);
  return {
    max: Math.round(s.at(-1)),
    median: +s[rounds >> 1].toFixed(1),
    over100ms: l.filter((x) => x > 100).length,
  };
};
(async () => {
  fs.mkdirSync('src', { recursive: true });
  await wait(5000);
  const saves = await timed(200, 60, (i) => fs.writeFileSync('src/main.ts', 'x'.repeat(2000) + i));
  const builds = await timed(5, 500, (i) => {
    fs.rmSync('dist', { recursive: true, force: true });
    fs.mkdirSync('dist/assets', { recursive: true });
    for (let f = 0; f < 50; f++)
      fs.writeFileSync('dist/assets/' + i + '-' + f + '.js', 'y'.repeat(20000));
  });
  console.log('DAY ' + JSON.stringify({ saves, builds }) + ' YAD');
})();
