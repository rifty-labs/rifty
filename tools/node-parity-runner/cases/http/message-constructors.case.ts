/** `util.inherits` over http's message classes and a response on a stream the program made. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  code: `
    const http = require('node:http');
    const util = require('node:util');
    const { Readable, Stream, Writable } = require('node:stream');
    const show = (label, value) => console.log(label, JSON.stringify(value));
    const attempt = (label, run) => {
      try { show(label, run() ?? null); } catch (err) { show(label, [err.name, err.code ?? null]); }
    };
    const head = (text) => text.replace(/Date: [^\\r]+/, 'Date: *');

    for (const name of ['OutgoingMessage', 'ServerResponse', 'IncomingMessage', 'Server']) {
      const ctor = http[name];
      const parent = Object.getPrototypeOf(ctor);
      show(name, [typeof ctor, ctor.name, ctor.length, parent.name,
        Object.getPrototypeOf(ctor.prototype) === parent.prototype]);
      // The runner itself wraps Server.prototype.listen.
      if (name !== 'Server') show(name + ' keys', Object.keys(ctor.prototype).sort());
    }
    show('chain', [
      Object.getPrototypeOf(http.OutgoingMessage) === Stream,
      Object.getPrototypeOf(http.IncomingMessage) === Readable,
      new http.ServerResponse({ method: 'GET' }) instanceof http.OutgoingMessage,
    ]);
    attempt('ServerResponse()', () => (0, http.ServerResponse)({ method: 'GET' }));
    attempt('new ServerResponse()', () => new http.ServerResponse());
    attempt('Server()', () => http.Server() instanceof http.Server);

    /** Its bytes, the way light-my-request keeps them. */
    const wire = () => {
      const chunks = [];
      const socket = new Writable({ write(chunk, _enc, cb) { chunks.push(chunk); cb(); } });
      return { socket, text: () => head(Buffer.concat(chunks).toString('latin1')) };
    };

    function Reply(req, note) {
      http.ServerResponse.call(this, req);
      this.note = note;
      this.seen = [];
      const { socket, text } = wire();
      this.text = text;
      this.assignSocket(socket);
      for (const event of ['prefinish', 'finish', 'close']) this.on(event, () => this.seen.push(event));
    }
    util.inherits(Reply, http.ServerResponse);
    Reply.prototype.writeHead = function (...args) {
      this.seen.push('writeHead');
      return http.ServerResponse.prototype.writeHead.apply(this, args);
    };

    function Ask(url) {
      http.IncomingMessage.call(this, { readable: false, destroyed: true });
      this.url = url;
      this.method = 'POST';
      this._parts = ['one,', 'two', null];
    }
    util.inherits(Ask, http.IncomingMessage);
    Ask.prototype._read = function () { this.push(this._parts.shift()); };

    class Shot extends http.ServerResponse {
      constructor(req) { super(req); this.text = wire(); this.assignSocket(this.text.socket); }
    }

    const plain = [];
    const adapter = {
      _writableState: {}, writable: true, on() {}, removeListener() {}, destroy() {}, cork() {}, uncork() {},
      write(data, encoding, cb) {
        if (typeof encoding === 'function') { cb = encoding; encoding = null; }
        plain.push(String(data));
        if (typeof cb === 'function') cb();
        return true;
      },
    };

    const req = (method, extra) => ({ method, headers: {}, httpVersionMajor: 1, httpVersionMinor: 1, ...extra });
    const ended = (res) => new Promise((resolve) => { res.on('finish', () => setImmediate(resolve)); });

    (async () => {
      const cases = {
        end: (res) => { res.setHeader('X-Case', 'Kept'); res.end('hi'); },
        chunks: (res) => { res.write('a'); res.write(Buffer.from('bc')); res.end('d'); },
        empty: (res) => { res.end(); },
        length: (res) => { res.writeHead(201, 'Made', { 'Content-Length': 2, 'Set-Cookie': ['a=1', 'b=2'] }); res.end('ok'); },
        close: (res) => { res.setHeader('Connection', 'close'); res.end('x'); },
        noContent: (res) => { res.statusCode = 204; res.end('dropped'); },
        flush: (res) => { res.flushHeaders(); res.end('late'); },
        removed: (res) => { for (const n of ['Date', 'Connection', 'Transfer-Encoding']) res.removeHeader(n); res.write('raw'); res.end(); },
        trailer: (res) => { res.setHeader('Trailer', 'X-Sum'); res.write('t'); res.addTrailers({ 'X-Sum': '1' }); res.end(); },
        hints: (res) => { res.writeEarlyHints({ link: '</a.css>; rel=preload' }); res.writeContinue(); res.end('after'); },
      };
      for (const [name, run] of Object.entries(cases)) {
        const res = new Reply(req('GET'), name);
        const done = ended(res);
        run(res);
        show(name + ' state', [res._hasBody, res.chunkedEncoding, res._last, res.headersSent, res.writableEnded, typeof res._header]);
        await done;
        show(name, [res.text(), res.seen, res.note, res instanceof Reply, res instanceof http.ServerResponse]);
      }
      for (const [name, from] of Object.entries({ HEAD: req('HEAD'), 'http/1.0': req('GET', { httpVersionMinor: 0 }) })) {
        const res = new Reply(from);
        const done = ended(res);
        res.write('body');
        res.end();
        await done;
        show(name, res.text());
      }

      const late = new http.ServerResponse(req('GET'));
      late.write('queued ');
      late.end('until a socket');
      show('unassigned', [late.outputData.length > 0, late.outputSize > 0, late.writableFinished, late.socket]);
      const target = wire();
      const done = ended(late);
      late.assignSocket(target.socket);
      await done;
      show('assigned later', [target.text(), target.socket._httpMessage === late]);
      attempt('assigned twice', () => new http.ServerResponse(req('GET')).assignSocket(target.socket));
      late.detachSocket(target.socket);
      show('detached', [late.socket, target.socket._httpMessage]);

      const shot = new Shot(req('GET'));
      const shotDone = ended(shot);
      shot.end('class');
      await shotDone;
      show('class extends', shot.text.text());

      const old = new http.ServerResponse(req('GET'));
      old.useChunkedEncodingByDefault = false;
      old._header = '';
      old.assignSocket(adapter);
      const oldDone = ended(old);
      old.writeHead(200, { A: 'b' });
      old.write('one');
      old.end('two');
      await oldDone;
      show('plain object socket', plain.map(head));

      const ask = new Ask('/in');
      ask.headers['x-set'] = 'yes';
      let body = '';
      for await (const chunk of ask) body += chunk;
      show('IncomingMessage.call', [body, ask.url, ask.method, ask.headers, ask.complete, ask instanceof Readable]);

      const message = new http.OutgoingMessage();
      attempt('OutgoingMessage.end', () => message.end('x'));
      message.setHeader('A-B', ['1', '2']);
      show('OutgoingMessage headers', [message.getHeaders(), message.getRawHeaderNames(), message.hasHeader('a-b')]);
      attempt('bad name', () => message.setHeader('a b', 'x'));
      attempt('bad value', () => message.setHeader('a', undefined));
      attempt('bad char', () => message.setHeader('a', 'x\\ny'));

      const App = function (handler) { http.Server.call(this, handler); this.mine = true; };
      util.inherits(App, http.Server);
      const app = new App((_req, res) => res.end('from App'));
      app.listen(0, () => http.get({ port: app.address().port, agent: false }, (res) => {
        let text = '';
        res.on('data', (d) => { text += d; });
        res.on('end', () => { show('Server.call', [text, app.mine, app instanceof http.Server]); app.close(); });
      }));
    })();
  `,
};

export default c;
