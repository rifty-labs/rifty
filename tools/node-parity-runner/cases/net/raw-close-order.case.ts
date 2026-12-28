import type { ParityCase } from '../../src/types.ts';

// One end of a raw connection beside a timer that is due (`T`) and the program's immediate (`I`): its
// 'finish' comes ahead of both, its 'close' between them. In Chromium a due timer overtakes messages, so
// the same program runs there too (`net-raw-close-order`). Left out, each in
// `net/path-socket-differences`: when the other end of the same process hears of it, whose 'close' is
// first of two, an immediate armed after destroy(), end() called in an immediate or in one of two due timers.
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 30_000,
  code: String.raw`
    const net = require('node:net');
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const arm = (log, ms) => { setTimeout(() => log.push('T'), ms); setImmediate(() => log.push('I')); };
    const busy = (ms) => { for (const until = performance.now() + ms; performance.now() < until; ); };
    /** Of socket, from a call or an event of its own on. */
    function watch(socket, log, event) {
      let on = !event;
      for (const name of ['error', 'end', 'finish', 'close']) socket.on(name, () => {
        if (on) log.push(name);
        if (name !== event) return;
        on = true;
        arm(log, 5);
        busy(10);
      });
      socket.resume();
    }
    /** Until all of names are in log, and a while for what comes too late. */
    const all = async (log, names) => {
      for (let left = 400; left && !names.every((name) => log.includes(name)); left--) await wait(5);
      await wait(20);
    };
    /** After end() the rest comes with the other end's answer. */
    const own = (call, log) => log.filter((name) => call !== 'end()' || !/end|close/.test(name)).join(' ');
    let paths = 0;
    async function pair(kind) {
      const server = net.createServer();
      const mine = new Promise((resolve) => server.on('connection', resolve));
      const at = kind === 'port' ? { port: 0, host: '127.0.0.1' } : { path: 'order-' + process.pid + '-' + ++paths + '.sock' };
      await new Promise((resolve) => server.listen(at, resolve));
      if (kind === 'port') at.port = server.address().port;
      const client = net.connect(at);
      await new Promise((resolve) => client.on('connect', resolve));
      return { client, server: await mine, over: () => { client.destroy(); server.close(); } };
    }
    const acts = {
      'end()': (socket) => socket.end(),
      'destroySoon()': (socket) => socket.destroySoon(),
      'destroy()': (socket) => socket.destroy(),
      'destroy(err)': (socket) => socket.destroy(new Error('mine')),
    };
    const sides = [['client', 'server'], ['server', 'client']];
    (async () => {
      for (const kind of ['port', 'path']) for (const [mine, other] of sides) for (const [call, act] of Object.entries(acts)) {
        // Its own call, the two armed before it. T of 0 against I alone: runtime-js/loop-phase-of-current-turn.
        for (const ms of call === 'end()' ? [5] : [0, 5]) {
          const ends = await pair(kind);
          const log = [];
          ends[other].on('error', () => {}).resume();
          watch(ends[mine], log);
          await wait(5);
          arm(log, ms);
          act(ends[mine]);
          busy(10);
          await all(log, ['T', 'I', 'close']);
          console.log(kind, mine, call, ms + ' ms:', own(call, log));
          ends.over();
        }
        // The other end's call, the two armed in the 'end' it brings.
        const ends = await pair(kind);
        const log = [];
        ends[other].on('error', () => {}).resume();
        watch(ends[mine], log, 'end');
        await wait(5);
        act(ends[other]);
        await all(log, ['T', 'I', 'close']);
        console.log(kind, mine, "'end' by the other's", call + ':', log.join(' '));
        ends.over();
      }
      // Both ends call.
      for (const kind of ['port', 'path']) for (const call of ['end()', 'destroy()']) {
        const ends = await pair(kind);
        const logs = { client: [], server: [] };
        for (const name of ['client', 'server']) watch(ends[name], logs[name]);
        await wait(5);
        for (const name of ['client', 'server']) arm(logs[name], 5);
        for (const name of ['client', 'server']) acts[call](ends[name]);
        for (const name of ['client', 'server']) {
          await all(logs[name], ['close']);
          console.log(kind, 'both', call, name + ':', own(call, logs[name]));
        }
        ends.over();
      }
    })();
  `,
};

export default c;
