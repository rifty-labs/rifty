/** `node:perf_hooks`'s histograms and `util.parseArgs` in a thread or a child: its own timers, its own `argv`. */
export const READINGS = `
const { createHistogram, monitorEventLoopDelay } = require('node:perf_hooks');
const { isMainThread, parentPort } = require('node:worker_threads');
const lines = [];
const samples = createHistogram();
for (let i = 1; i <= 100; i++) samples.record(i * 1000);
lines.push([samples.constructor.name, samples.count, samples.mean, samples.percentile(99)].join());
if (!isMainThread) process.argv.push('-p1'); // rifty's Worker takes no argv (compat)
const { values } = require('node:util').parseArgs({ options: { port: { type: 'string', short: 'p' } } });
lines.push(JSON.stringify(values));
const delay = monitorEventLoopDelay({ resolution: 5 });
lines.push([delay.constructor.name, delay.enable()].join());
// A loaded machine merges readings: wait in turns, not for a time.
const until = (ready, then, turns = 100) => {
  if (ready() || turns === 0) then();
  else setTimeout(until, 5, ready, then, turns - 1);
};
until(() => delay.count >= 2, () => {
  const { count } = delay;
  const end = performance.now() + 60;
  while (performance.now() < end);
  until(() => delay.count > count && delay.max >= 60e6, () => {
    lines.push([delay.count > count, delay.max >= 60e6, delay.min > 0].join());
    const text = lines.join(' ');
    if (isMainThread) process.stdout.write(text);
    else parentPort.postMessage(text);
    // Left on: it holds neither a thread nor a child.
  });
});
`;
