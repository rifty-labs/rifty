// What process.cpuUsage() counts, in ms: `{ [work]: [user, system] }`, each a difference.
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const { execSync } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

const now = performance.now.bind(performance);
const busy = (ms) => {
  for (const end = now() + ms; now() < end; );
};
const each = async (step) => {
  for (let i = 0; i < 40; i++) {
    await step();
    busy(5);
  }
};

const works = {
  loop: () => busy(200),
  promises: () => each(() => null),
  timers: () => each(() => wait(5)),
  files: () => each(() => fs.promises.readFile(__filename)),
  // The browser settles its promise in no turn.
  blobs: () => each(() => new Blob([new Uint8Array(1_000_000)]).arrayBuffer()),
  async server() {
    const server = http.createServer((_, response) => {
      busy(5);
      response.end('ok');
    });
    await new Promise((done) => server.listen(0, done));
    const { port } = server.address();
    for (let i = 0; i < 40; i++)
      await new Promise((done) => http.get({ port }, (reply) => reply.resume().on('end', done)));
    server.close();
  },
  idle: () => wait(1000),
  sleep: () => execSync('sleep 1'),
  /** SQLite's own wait for a lock another connection holds. */
  locked() {
    const { DatabaseSync } = require('node:sqlite');
    const file = `${require('node:os').tmpdir()}/cpu-usage-${process.pid}.db`;
    const [holder, waiter] = [0, 1].map(() => new DatabaseSync(file, { timeout: 1000 }));
    holder.exec('BEGIN EXCLUSIVE');
    const from = now();
    assert.throws(() => waiter.exec('BEGIN EXCLUSIVE'), /locked/);
    assert.ok(now() - from >= 900);
    holder.close();
    waiter.close();
    fs.rmSync(file, { force: true });
  },
  syncFiles() {
    for (let i = 0; i < 300; i++) fs.statSync(__filename);
  },
};

(async () => {
  const seen = {};
  for (const name of process.argv.slice(2)) {
    const before = process.cpuUsage();
    await works[name]();
    const { user, system } = process.cpuUsage(before);
    seen[name] = [user, system].map((us) => Math.round(us / 1000));
  }
  console.log(JSON.stringify(seen));
})();
