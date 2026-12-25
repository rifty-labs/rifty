/** Path sockets in one process: the entry in the file system, errors, names, the socket's state. */
import type { ParityCase } from '../../src/types.ts';

const c: ParityCase = {
  kind: 'http',
  drainCapMs: 10_000,
  code: `
    const net = require('node:net');
    const fs = require('node:fs');
    const path = require('node:path');
    const { once } = require('node:events');
    const dir = path.join(fs.realpathSync('.'), 's');
    fs.mkdirSync(dir);
    const at = path.join(dir, 'a.sock');
    const plain = (text) => String(text).replaceAll(dir, '<dir>');
    const shape = (e) => plain([e.code, e.errno, e.syscall, e.address, e.port, e.message].join(' | '));
    const fail = (emitter) => new Promise((ok) => emitter.on('error', (e) => ok(shape(e))).on('listening', () => ok('listening')).on('connect', () => ok('connected')));
    const up = (server, ...args) => new Promise((ok) => server.listen(...args, ok));
    const close = (server) => new Promise((ok) => server.close(ok));
    const attempt = (name, run) => { try { console.log(name, plain(run())); } catch (e) { console.log(name, e.code, plain(e.message)); } };
    // The runner drains timers, not open sockets.
    const running = setInterval(() => {}, 1000);
    (async () => {
      let server = net.createServer();
      server.listen(at);
      console.log('same tick', fs.existsSync(at), server.listening, server.address() === at);
      await once(server, 'listening');
      const stat = fs.statSync(at);
      console.log('stat', stat.isSocket(), stat.isFile(), stat.isDirectory(), stat.isSymbolicLink(), stat.size, fs.lstatSync(at).isSocket());
      console.log('big', fs.statSync(at, { bigint: true }).isSocket(), (await fs.promises.stat(at)).isSocket(), fs.readdirSync(dir));
      fs.chmodSync(at, 0o600);
      console.log('chmod', fs.statSync(at).mode.toString(8));
      fs.utimesSync(at, 1000, 2000);
      console.log('utimes', fs.statSync(at).mtimeMs);
      attempt('access', () => fs.accessSync(at));
      attempt('realpath', () => path.basename(fs.realpathSync(at)));
      attempt('realpath.native', () => path.basename(fs.realpathSync.native(at)));
      attempt('readlink', () => fs.readlinkSync(at));
      attempt('read', () => fs.readFileSync(at));
      attempt('write', () => fs.writeFileSync(at, 'x'));
      attempt('open', () => fs.openSync(at, 'r'));
      attempt('append', () => fs.appendFileSync(at, 'x'));
      attempt('exclusive', () => fs.openSync(at, 'wx'));
      attempt('copyFile', () => fs.copyFileSync(at, at + '2'));
      attempt('under', () => fs.statSync(at + '/x'));
      attempt('mkdir', () => fs.mkdirSync(at));
      attempt('readdir', () => fs.readdirSync(at));

      attempt('again', () => server.listen(at));
      console.log('taken:', await fail(net.createServer().listen(at)));
      console.log('missing:', await fail(net.connect(at + 'x')));
      console.log('under a file:', await fail(net.connect(at + '/x')));
      console.log('listen under a file:', await fail(net.createServer().listen(at + '/x')));
      console.log('listen in no directory:', await fail(net.createServer().listen(path.join(dir, 'no', 'a.sock'))));
      console.log('long:', (await fail(net.createServer().listen('/' + 'x'.repeat(108)))).slice(0, 30));
      console.log('to a directory:', await fail(net.connect(dir)));
      fs.writeFileSync(path.join(dir, 'file'), 'text');
      console.log('a file:', await fail(net.connect(path.join(dir, 'file'))), '/', await fail(net.createServer().listen(path.join(dir, 'file'))));

      fs.symlinkSync(at, path.join(dir, 'link'));
      console.log('a link:', fs.statSync(path.join(dir, 'link')).isSocket(), fs.lstatSync(path.join(dir, 'link')).isSymbolicLink());
      for (const target of ['link', 'moved']) {
        if (target === 'moved') fs.renameSync(at, path.join(dir, 'moved'));
        const socket = net.connect({ path: path.join(dir, target) });
        await once(socket, 'connect');
        console.log('through', target);
        socket.destroy();
      }
      await close(server);
      console.log('closed', server.address() === at, server.listening, fs.readdirSync(dir));
      console.log('moved, closed:', await fail(net.connect(path.join(dir, 'moved'))));
      fs.unlinkSync(path.join(dir, 'moved'));

      const [a, b] = [net.createServer(), net.createServer()];
      await up(a, at);
      fs.rmSync(at);
      await up(b, { path: at, readableAll: true, writableAll: true });
      console.log('all may', (fs.statSync(at).mode & 0o666).toString(8));
      await close(a);
      console.log('a closed: b file', fs.existsSync(at));
      await close(b);

      require('node:process').chdir(dir);
      server = net.createServer((socket) => socket.end('hi'));
      await up(server, 'rel.sock');
      console.log('relative', server.address(), fs.existsSync(path.join(dir, 'rel.sock')));
      const events = [];
      const socket = net.createConnection('./rel.sock', () => events.push('callback'));
      for (const event of ['connect', 'ready', 'end', 'close']) socket.on(event, () => events.push(event));
      console.log('opening', socket.connecting, socket.pending, socket.readyState, socket.bytesRead);
      await once(socket, 'connect');
      console.log('open', socket.connecting, socket.pending, socket.readyState, JSON.stringify(socket.address()), socket.remoteAddress, socket.localPort);
      let text = '';
      for await (const chunk of socket.setNoDelay().setKeepAlive(true).setEncoding('utf8')) text += chunk;
      if (!socket.closed) await once(socket, 'close');
      console.log(text, socket.bytesRead, socket.readyState, socket.destroyed, events.join());
      server.maxConnections = 0;
      server.on('drop', (data) => console.log('drop', data));
      const dropped = net.connect('rel.sock').resume();
      console.log('dropped close', (await once(dropped, 'close'))[0]);
      await close(server);
      console.log('left', fs.readdirSync(dir).join());

      attempt('path 5', () => net.connect({ path: 5 }));
      console.log('refs', server.unref() === server, server.ref() === server);
      fs.rmSync(dir, { recursive: true });
      clearInterval(running);
    })();
  `,
};
export default c;
