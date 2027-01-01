// Run a copy outside the repository (CommonJS). min.js with three immediates: from each context that can queue them, the timer's delay 5 or 0.
const fs = require('node:fs');
const turn = (done) => (delay) => {
  const log = [];
  setTimeout(() => log.push('T'), delay);
  for (const name of ['I1', 'I2', 'I3']) setImmediate(() => log.push(name));
  setTimeout(() => done(log.join()), 60);
  for (const from = Date.now(); Date.now() - from < 20; );
};
const from = {
  main: (run) => run(),
  'a timer': (run) => setTimeout(run, 1),
  'an immediate': (run) => setImmediate(run),
  'an fs callback': (run) => fs.stat('.', run),
};
const only = (name, delay) =>
  new Promise((ok) => from[name](() => turn(ok)(delay))).then((order) =>
    console.log(`${name}, ${delay}: ${order}`),
  );
// `main` is first, so its first row is the main module's own turn.
(async () => {
  for (const delay of [5, 0])
    for (const name of Object.keys(from))
      if (name !== 'main' || delay === 5) await only(name, delay);
})();
