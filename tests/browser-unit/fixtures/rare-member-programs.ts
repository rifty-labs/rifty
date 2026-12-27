/** What a program can ask of its process and its threads, and gets no other way. */

/** The standard streams are left out: Node lists each once the program touched it, rifty none. */
const show = `const show = (what) =>
  console.log(what, process.getActiveResourcesInfo().filter((name) => !/^(PipeWrap|TTYWrap)$/.test(name)).sort().join(' '));
const { once } = require('node:events');
`;

export const activeChildProgram = `${show}const child = require('node:child_process').spawn(process.execPath, ['-e', '0']);
show('child');
once(child, 'close').then(() => setTimeout(() => setImmediate(show, 'after its close'), 30));
`;

export const activeResourcesProgram = `${show}const { MessageChannel } = require('node:worker_threads');
const soon = () => new Promise((resolve) => setTimeout(resolve, 30));
(async () => {
  show('main');
  const timer = setTimeout(() => {}, 1e6);
  const other = setInterval(() => {}, 1e6);
  show('two timers');
  other.unref();
  show('one unref()ed');
  clearTimeout(timer);
  clearInterval(other);
  show('none');
  const immediate = setImmediate(() => {});
  show('immediate');
  clearImmediate(immediate);
  const { port1 } = new MessageChannel();
  port1.ref();
  show('port');
  port1.close();
  await soon();
  const channel = new BroadcastChannel('x');
  show('BroadcastChannel');
  channel.close();
  await soon();
  const server = require('node:http').createServer((request, response) => response.end('x')).listen(0);
  await once(server, 'listening');
  show('server');
  server.unref();
  show('server unref()ed');
  server.close();
  await soon();
  require('node:fs').readFile(__filename, () => {});
  show('readFile');
  await soon();
  show('end');
})();
`;

/** Elapsed times differ from run to run: what the program prints of them does not. */
export const eventLoopUtilizationProgram = `const { performance, eventLoopUtilization } = require('node:perf_hooks');
const busy = (ms) => {
  const start = Date.now();
  while (Date.now() - start < ms);
};
const near = (value, wanted) => (Math.abs(value - wanted) < wanted / 2 ? 'about ' + wanted : 'got ' + value);
console.log(eventLoopUtilization === performance.eventLoopUtilization, eventLoopUtilization.name, eventLoopUtilization.length);
busy(50);
console.log('before the loop', JSON.stringify(eventLoopUtilization()));
const start = eventLoopUtilization();
setTimeout(() => {
  const waited = eventLoopUtilization(start);
  console.log('waited', near(waited.idle, 400), waited.active < 100, waited.utilization < 0.2);
  const before = eventLoopUtilization();
  busy(400);
  const after = eventLoopUtilization();
  const worked = eventLoopUtilization(before);
  console.log('worked', worked.idle < 5, near(worked.active, 400), worked.utilization > 0.98);
  const between = eventLoopUtilization(after, before);
  console.log('between', between.active === after.active - before.active, between.idle === after.idle - before.idle);
  console.log(Object.keys(after), after.utilization === after.active / (after.idle + after.active));
  setTimeout(() => {
    const half = eventLoopUtilization(before);
    console.log('idle again', near(half.idle, 400), near(half.active, 400));
  }, 400);
}, 400);
`;

export const environmentDataProgram = `const { Worker, isMainThread, setEnvironmentData, getEnvironmentData, parentPort } = require('node:worker_threads');
if (isMainThread) {
  console.log(getEnvironmentData('a'), setEnvironmentData.length, getEnvironmentData.length);
  const key = { an: 'object' };
  setEnvironmentData('a', { b: [1, new Date(0)] });
  setEnvironmentData(key, 'by identity');
  setEnvironmentData('gone', 1);
  setEnvironmentData('gone', undefined);
  console.log(getEnvironmentData('a'), getEnvironmentData(key), getEnvironmentData('gone'));
  const worker = new Worker(__filename);
  setEnvironmentData('a', 'later');
  worker.on('message', (message) => console.log('thread', message));
  worker.on('exit', () => {
    console.log(getEnvironmentData('a'), getEnvironmentData('from the thread'));
    setEnvironmentData('f', () => {});
    try {
      new Worker(__filename);
    } catch (error) {
      console.log(error.name);
    }
  });
} else if (getEnvironmentData('nested')) {
  parentPort.postMessage([getEnvironmentData('a'), getEnvironmentData('nested')]);
} else {
  parentPort.postMessage([getEnvironmentData('a'), getEnvironmentData('gone')]);
  setEnvironmentData('nested', 2);
  setEnvironmentData('from the thread', 1);
  const nested = new Worker(__filename);
  nested.on('message', (message) => parentPort.postMessage(message));
}
`;
