import type { ParityCase } from '../../src/types.ts';

// What the loop runs after an event of a client's connection that ends: its 'finish', the program's
// immediate, its 'close', then a timer that is due (#1735). At the event a scene is named for the program arms a
// 10 ms timer and an immediate and keeps the thread for 20 ms: the timer is due before the loop goes on.
// Left out, each in compat: an immediate armed after destroy(), destroy() in an immediate; the
// server's side of the connection, whose 'close' comes ahead of the immediate.
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 30_000,
  code: String.raw`
    const http = require('node:http');
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

    function recorder(event) {
      const log = [];
      let on = false;
      const at = (name) => {
        if (on) log.push(name);
        if (name !== event || on) return;
        on = true;
        setTimeout(() => log.push('timer'), 10);
        setImmediate(() => log.push('immediate'));
        for (const until = performance.now() + 20; performance.now() < until; );
      };
      at.log = log;
      at.all = async (...last) => {
        for (let left = 400; left && !last.every((name) => log.includes(name)); left--) await wait(5);
        await wait(20);
      };
      return at;
    }
    const watch = (at, emitter, name, events) => {
      for (const event of events) emitter.on(event, () => at(name + ' ' + event));
    };
    const listening = async (server) => {
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return { port: server.address().port, host: '127.0.0.1' };
    };

    async function client(at, agent) {
      const server = http.createServer((req, res) => res.end('ok'));
      const req = http.get({ ...(await listening(server)), agent });
      watch(at, req, 'req', ['close']);
      req.on('socket', (socket) => watch(at, socket, 'socket', ['finish', 'free', 'close']));
      req.on('response', (res) => { watch(at, res, 'res', ['end', 'close']); res.resume(); });
      await at.all('immediate', 'timer', ...(agent ? [] : ['socket close']));
      if (agent) agent.destroy();
      server.close();
    }

    async function closing(at, connected) {
      let answer;
      const server = http.createServer((req, res) => {
        answer = res;
      });
      const address = await listening(server);
      server.on('close', () => at('server close'));
      if (connected) http.get({ ...address, agent: false }, (res) => res.resume());
      while (connected && !answer) await wait(2);
      server.close(() => at('callback'));
      if (answer) answer.end('ok');
      at('close()');
      await at.all('immediate', 'timer');
    }

    const kept = () => new http.Agent({ keepAlive: true });
    const scenes = [
      ['client', (at) => client(at, false), ['res end', 'res close', 'socket finish']],
      ['client, keep-alive', (at) => client(at, kept()), ['res end', 'res close', 'socket free']],
      ['server.close(), no connection', (at) => closing(at, false), ['close()']],
      ['server.close(), a connection', (at) => closing(at, true), ['close()']],
    ];
    (async () => {
      for (const [name, scene, events] of scenes) {
        for (const event of events) {
          const at = recorder(event);
          await scene(at);
          console.log(name + ', at ' + event + ': ' + at.log.join(', '));
        }
      }
    })();
  `,
};

export default c;
