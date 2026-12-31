import type { ParityCase } from '../../src/types.ts';

// What a connection does next is decided by the order of events on it: every short one, against Node.
// F, S, U: a request answered at once, in two parts, before its upload is whole. s, u: its rest.
// H: half a head. E: end(). C: server.close(). K: closeIdleConnections(). A: closeAllConnections(). P, R: pause, resume.
// D: destroy(). N: end() in the first 'data' to come. W: most of the server's keep-alive limit (timeout and buffer) goes by, WW all of it. `,`: all that is due has come. `half`: allowHalfOpen.
// Left out, each in compat: two requests at once, end() inside a request, destroy() or the server's
// close in the tick of a write.
const c: ParityCase = {
  kind: 'http',
  drainCapMs: 30_000,
  code: String.raw`
    const http = require('node:http');
    const net = require('node:net');
    const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const head = (path, more = '') => path + ' HTTP/1.1\r\nHost: own.test\r\n' + more + '\r\n';

    // Both ends live in this process: what is due is on its way, and has come once the loop turned ten
    // times with nothing new. A busy machine makes turns longer, not fewer.
    const turn = () => new Promise((resolve) => setTimeout(() => setImmediate(resolve), 1));

    async function scene(name, allowHalfOpen) {
      const log = [], served = [];
      let bytes = 0;
      const settled = async () => {
        for (let still = 0, seen = -1; still < 10; still++) {
          const now = log.length + served.length + bytes;
          if (now !== seen) { still = 0; seen = now; }
          await turn();
        }
      };
      let finish, busy = false, text = '', writes = 0;
      const server = http.createServer((req, res) => {
        const path = req.url.slice(1);
        served.push(path);
        req.on('error', () => {});
        res.on('close', () => { if (!res.writableFinished) served.push(path + ' cut'); });
        if (path === 'slow') { req.resume(); res.write('sl'); busy = true; finish = () => { busy = false; res.end('ow'); }; }
        else if (path === 'early') res.writeHead(401).end('no');
        else res.end('fast');
      });
      server.keepAliveTimeout = 200;
      server.on('clientError', (err, socket) => socket.destroy());
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      const socket = net.connect({ port: server.address().port, host: '127.0.0.1', allowHalfOpen, noDelay: true }); // Nagle's wait is a clock too
      let onData = () => {};
      const wanted = [];
      // A read side that ended takes nothing more: an answer cut on its way is told, not waited for.
      const come = async (part) => { while (!text.includes(part) && !socket.destroyed && !socket.readableEnded && !socket.isPaused()) await wait(5); text = ''; };
      socket.on('data', (data) => {
        text += data.toString('latin1');
        bytes += data.length;
        onData();
        for (const part of data.toString('latin1').match(/HTTP\/1\.1 \d+|fast|sl|ow|no\b/g) ?? []) log.push(part.slice(-4).trim());
      });
      // N: Node's answer is one part, here its head comes first, and 'finish' behind that.
      for (const event of name.includes('N') ? ['end', 'close'] : ['end', 'finish', 'close']) socket.on(event, () => log.push(event));
      socket.on('error', (err) => log.push('error ' + err.code));
      const write = (data, part) => {
        const at = ++writes;
        if (part) wanted.push(part);
        socket.write(data, (err) => log.push('w' + at + (err ? ' ' + err.code : '')));
      };
      const events = {
        F: () => write(head('GET /fast'), 'fast'),
        S: () => write(head('GET /slow'), 'sl'),
        s: () => { wanted.push('ow'); finish(); },
        U: () => write(head('POST /early', 'Content-Length: 8\r\n') + 'half', 'no'),
        u: () => write('rest'),
        H: () => write('GET /fast HT'),
        h: () => write('TP/1.1\r\nHost: own.test\r\n\r\n', 'fast'),
        E: () => socket.end(),
        C: () => server.close(),
        K: () => server.closeIdleConnections(),
        A: () => server.closeAllConnections(),
        P: () => socket.pause(),
        R: () => socket.resume(),
        D: () => socket.destroy(),
        N: () => { onData = () => { onData = () => {}; socket.end(); }; },
      };
      await new Promise((resolve) => socket.on('connect', resolve));
      for (const step of name) {
        if (step === 'W') { await wait(700); continue; }
        if (step !== ',') { events[step](); continue; }
        for (const part of wanted.splice(0)) await come(part);
        await settled();
      }
      if (name.includes('P')) { await settled(); log.push('resumed'); socket.resume(); }
      await settled();
      // The server's own limit ends it, unless an answer is still due.
      const ended = () => socket.destroyed || (allowHalfOpen && socket.readableEnded);
      while (!ended() && !busy) await wait(5);
      await settled();
      const state = socket.destroyed ? 'closed' : 'open';
      socket.destroy();
      server.close();
      server.closeAllConnections();
      return name + (allowHalfOpen ? ' half' : '') + ': ' + log.join(' ') + ' | ' + state + ' | ' + served.join(' ');
    }

    const names = new Set();
    for (const state of ['F', 'F,', 'F,F,', 'S,', 'S,s,', 'S,s', 'U,', 'U,u,', 'H,h,', 'F,H,', '']) {
      const at = state.endsWith(',') || state === '';
      const inHead = state === 'F,H,', busy = state === 'S,', upload = state === 'U,';
      const after = ['E', 'C', 'K', 'P', 'D'].filter((event) => !(inHead && event === 'E') && !(state === 'F' && event === 'D'));
      if (state && !inHead) names.add(state);
      for (const one of [...after, 'A']) {
        if (one !== 'A' || (state && state !== 'F')) names.add(state + one);
        for (const gap of ['', ',']) for (const two of ['E', 'C', 'K', 'A', 'R', 'D', 'F', 's', 'u']) {
          if (two === one || (two === 'R') !== (one === 'P' && two === 'R') || one === 'D') continue;
          if ('Fsu'.includes(two) && one === 'E') continue;
          if (two === 'F' && (busy || upload || inHead || !at)) continue;
          if ((two === 's' && !busy) || (two === 'u' && !upload) || (two === 'E' && inHead)) continue;
          if (two === 'D' && state === 'F' && !gap) continue;
          if ((one === 'A' || two === 'A') && (state === '' || state === 'F')) continue;
          names.add(state + one + gap + two);
        }
      }
    }
    for (const name of ['NU,', 'NF,', 'U,WuW,F,', 'U,WuWW', 'F,WHWh,', 'F,WHWW', 'S,Cs,', 'S,C,s,A', 'S,K,s,K', 'U,u,H,A', 'U,A', 'F,H,A', 'S,WWs,', 'F,S,WWs,']) names.add(name);
    // Nothing asked, nothing due: only a close of either side is to be told.
    const all = [...names].filter((name) => /[EDFSUH]/.test(name)).flatMap((name) => [[name, false], [name, true]]);
    const lines = [];
    let next = 0;
    const work = async () => { for (let at; (at = next++) < all.length; ) lines[at] = await scene(...all[at]); };
    Promise.all(Array.from({ length: 100 }, work)).then(() => { for (const line of lines) console.log(line); });
  `,
};
export default c;
