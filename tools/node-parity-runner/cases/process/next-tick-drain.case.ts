import { runPrograms } from '../domain/run-programs.ts';

// Keep a live tail across several queue compactions, including a handled throw.
export default runPrograms({
  'ticks.cjs': `
const { AsyncLocalStorage } = require('node:async_hooks');
const store = new AsyncLocalStorage();
const width = 1537;
let seen = 0;
process.on('uncaughtException', (error) => {
  console.log('caught', error.message, seen, store.getStore());
  process.nextTick(() => console.log('from handler', seen, store.getStore()));
});
function step(index, lane) {
  if (seen !== index || lane !== index % width || store.getStore() !== lane) {
    console.log('mismatch', seen, index, lane, store.getStore());
    process.exit(1);
  }
  seen++;
  if (index + width < 8192) process.nextTick(step, index + width, lane);
  if (index === 2048) throw new Error('tick');
}
for (let i = 0; i < width; i++) store.run(i, () => process.nextTick(step, i, i));
Promise.resolve().then(() => console.log('job', seen, store.getStore()));
process.on('exit', () => console.log('exit', seen));
`,
  // A redundant drain scheduled between the jobs would take the first job's
  // tick before the second job runs.
  'successor.cjs': `
let seen = 0;
function step() {
  if (++seen === 1) queueMicrotask(() => process.nextTick(() => console.log('tick', seen)));
  if (seen < 4097) process.nextTick(step);
  else queueMicrotask(() => console.log('job', seen));
}
process.nextTick(step);
`,
});
