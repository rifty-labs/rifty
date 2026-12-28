import type { ParityCase } from '../../src/types.ts';

// A client connection's 'close' beside a timer that is due and the program's immediate (#1735). `T` the
// timer, `I` the immediate, `close` the socket's. In Chromium a due timer overtakes a message posted
// later, and an immediate is one, so the same program runs there too (`http-connection-close-beside-timers`).
// Left out, each in compat: an immediate armed after destroy(), destroy() in an immediate.
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 30_000,
  code: String.raw`
    const http = require('node:http');
    const { stat } = require('node:fs');
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const busy = (ms) => { for (const until = performance.now() + ms; performance.now() < until; ); };
    const listening = async (server) => {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { port: server.address().port, host: '127.0.0.1', agent: false };
    };
    /** Until each of names is in log, and a while for what comes too late. */
    const all = async (log, names) => {
      for (let left = 400; left && !names.every((name) => log.includes(name)); left--) await wait(5);
      await wait(20);
    };

    // The connection ends by itself; at event the program arms the two and keeps the thread.
    async function ends(event, immediate) {
      const log = [];
      const at = (name) => {
        if (name !== event) return;
        setTimeout(() => log.push('T'), 10);
        if (immediate) setImmediate(() => log.push('I'));
        busy(20);
      };
      const server = http.createServer((req, res) => res.end('ok'));
      const req = http.get(await listening(server), (res) => {
        res.on('end', () => at('response end')).on('close', () => at('response close')).resume();
      });
      req.on('socket', (socket) => {
        socket.on('finish', () => at('socket finish')).on('close', () => log.push('close'));
      });
      await all(log, ['T', 'close']);
      server.close();
      return log;
    }

    // Beside long timers that come due all the time: Chromium may bring one some ms late, behind T.
    async function amongLongTimers() {
      let on = true;
      let armed = 0;
      const again = () => { if (on) setTimeout(again, 40 + ((armed++ * 7) % 25)); };
      for (let i = 0; i < 20; i++) again();
      const orders = new Set();
      for (let i = 0; i < 12; i++) orders.add((await ends('response end', true)).join(' '));
      on = false;
      return [...orders];
    }

    // An early answer. A request ended in its 'end' is closed ahead of the timer: a late end(chunk) is dropped.
    async function early(ended) {
      const log = [];
      const server = http.createServer((req, res) => res.writeHead(413, { Connection: 'close' }).end('no'));
      const req = http.request({ ...(await listening(server)), method: 'PUT' }, (res) => {
        res.resume().on('end', () => {
          if (ended) req.end();
          setTimeout(() => { log.push('T'); req.end('z'); }, 0);
          busy(20);
        });
      });
      req.on('error', (error) => log.push('error ' + error.code)).on('close', () => log.push('close'));
      req.write('a');
      await all(log, ['T', 'close']);
      server.closeAllConnections();
      server.close();
      return log;
    }

    // The program destroys the socket of an open request.
    async function destroyed(run, names) {
      const log = [];
      const server = http.createServer(() => {});
      const req = http.get(await listening(server));
      req.on('error', () => {});
      const socket = await new Promise((resolve) => req.on('socket', resolve));
      await wait(20);
      socket.on('close', () => log.push('close'));
      run(socket, (name) => () => log.push(name));
      await all(log, [...names, 'close']);
      server.closeAllConnections();
      server.close();
      return log;
    }
    const beside = (socket, at) => {
      setTimeout(at('T'), 1);
      setImmediate(at('I'));
      socket.destroy();
      busy(5);
    };

    // An immediate that throws is an uncaught exception, and what waits behind it runs.
    async function throws() {
      const log = [];
      const heard = (error, origin) => log.push(error.message + ' ' + origin);
      const rejected = (error) => log.push('rejection ' + error.message);
      // The runner's process keeps the listeners of the programs before this one.
      process.removeAllListeners('uncaughtException').on('uncaughtException', heard).on('unhandledRejection', rejected);
      const server = http.createServer((req, res) => res.end('ok'));
      const req = http.get(await listening(server), (res) => {
        res.resume().on('end', () => {
          setTimeout(() => log.push('T'), 1);
          setImmediate(() => { log.push('I'); throw new Error('mine'); });
          setImmediate(() => log.push('I2'));
          busy(5);
        });
      });
      req.on('socket', (socket) => socket.on('close', () => log.push('close')));
      await all(log, ['T', 'I2', 'close']);
      process.off('uncaughtException', heard).off('unhandledRejection', rejected);
      server.close();
      return log;
    }

    (async () => {
      const say = (name, log) => console.log(name + ': ' + log.join(', '));
      for (const event of ['response end', 'response close', 'socket finish']) {
        say(event, await ends(event, false));
        say(event + ', an immediate', await ends(event, true));
      }
      say('response end, an immediate, long timers', await amongLongTimers());
      say('early answer, request open', await early(false));
      say('early answer, request ended', await early(true));
      say('destroy() in a promise job', await destroyed((s, at) => Promise.resolve().then(() => beside(s, at)), ['T', 'I']));
      say('destroy() in an fs callback', await destroyed((s, at) => stat('.', () => beside(s, at)), ['T', 'I']));
      // Node ends its timers phase first, without a timer that comes due while it runs.
      say('destroy() in the first of two due timers', await destroyed((s, at) => {
        setTimeout(() => { at('T1')(); setImmediate(at('I')); s.destroy(); }, 5);
        setTimeout(at('T2'), 6);
        busy(15);
      }, ['T1', 'T2', 'I']));
      // Other clients connect meanwhile: a turn of theirs is due among the program's timers.
      const others = http.createServer((req, res) => res.end('ok'));
      const to = await listening(others);
      const connect = (clock) => destroyed((s, at) => {
        setTimeout(() => { at('T1')(); setImmediate(at('I')); s.destroy(); }, 5);
        busy(6);
        const T2 = setTimeout(at('T2'), 3);
        setTimeout(at('T3'), 4);
        clock?.(T2);
        for (let i = 0; i < 4; i++) http.get(to, (res) => res.resume());
        queueMicrotask(() => process.nextTick(() => queueMicrotask(() => busy(15)))); // Behind their ticks.
      }, ['T1', 'T2', 'T3', 'I']);
      say('destroy() in the first of three, others connect', await connect());
      const { setTimeout: real } = globalThis;
      say("the same, the program's clock gives T2 for a timer of 0", await connect((T2) => {
        globalThis.setTimeout = (run, ms) => { const timer = real(run, ms); return ms === 0 ? T2 : timer; };
      }));
      globalThis.setTimeout = real;
      others.close();
      say('destroy() in the second, the first armed a third', await destroyed((s, at) => {
        setTimeout(() => { at('T1')(); setTimeout(at('T3'), 1); busy(5); }, 5);
        setTimeout(() => { at('T2')(); setImmediate(at('I')); s.destroy(); }, 6);
        busy(15);
      }, ['T1', 'T2', 'T3', 'I']));
      say('an immediate that throws', await throws());
    })();
  `,
};

export default c;
