import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import lateWrite from '../../tools/node-parity-runner/cases/http/late-write-after-early-answer-keep-alive.case.ts';
import { bootOwner, closeOwner, execLine, gotoHarness, writeOwnerFile } from './fixtures.ts';

/**
 * C33. A server of the project answers before the upload's end, without `Connection: close`; a keep-alive agent
 * carries the request. Chromium alone: a tick there is not a task (on the Node host both are promise jobs).
 */
const PROGRAMS = {
  // Node: the request ends a tick after `end()`; a write after it is silent.
  'late-write.cjs': lateWrite.code,
  // The agent's next request after such an answer gets its own; the late write broke nothing.
  'next-request.cjs': String.raw`
    const http = require('node:http');
    const srv = http.createServer((req, res) => {
      if (req.url === '/early') return res.writeHead(413).end('no');
      req.resume().on('end', () => res.end('own ' + req.url));
    });
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const options = { port: srv.address().port, host: '127.0.0.1', agent };
      const out = [];
      const second = () => http.get({ ...options, path: '/second' }, (res) => {
        let body = '';
        res.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => {
          out.push(res.statusCode + ' ' + body);
          console.log(out.join(', '));
          agent.destroy();
          srv.close();
        });
      }).on('error', (e) => out.push('second error ' + e.code));
      const req = http.request({ ...options, method: 'PUT', path: '/early' }, (res) => {
        res.resume().on('end', () => {
          out.push(res.statusCode);
          req.end();
          queueMicrotask(() => req.end('z'));
          req.on('close', () => setImmediate(second));
        });
      });
      req.on('error', (e) => out.push('first error ' + e.code));
      req.write('a');
    });
  `,
  // Writes the socket took before an end() in the same tick: told in their order, then 'finish', ahead of a promise job.
  'end-after-writes.cjs': String.raw`
    const http = require('node:http');
    const srv = http.createServer((req, res) => res.writeHead(413).end('no'));
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const out = [];
      const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' }, (res) => {
        res.resume().on('end', () => {
          req.write('b', () => out.push('writecb b'));
          req.write('c', () => out.push('writecb c'));
          req.end(() => out.push('endcb'));
          queueMicrotask(() => out.push('job'));
        });
      });
      req.on('finish', () => out.push('finish'));
      req.on('close', () => setImmediate(() => {
        console.log(out.join(', '));
        agent.destroy();
        srv.close();
      }));
      req.write('a');
    });
  `,
  // Out of that case nothing is told sooner. write() and end() of two async contexts or domains, a tick apart: each callback in its own.
  'write-store.cjs': String.raw`
    const http = require('node:http');
    const { AsyncLocalStorage } = require('node:async_hooks');
    const store = new AsyncLocalStorage();
    const ender = require('node:domain').create();
    const inDomain = () => (process.domain === ender ? 'the domain' : 'no domain');
    const srv = http.createServer((req, res) => res.writeHead(413).end('no'));
    const row = (write, end, where) => new Promise((done) => {
      const agent = new http.Agent({ keepAlive: true });
      const out = [];
      const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' }, (res) => {
        res.resume().on('end', () => {
          write(() => req.write('b', () => out.push('writecb in ' + where())));
          process.nextTick(() => end(() => req.end(() => out.push('endcb in ' + where()))));
        });
      });
      req.on('close', () => setImmediate(() => {
        agent.destroy();
        done(out.join(', '));
      }));
      req.write('a');
    });
    srv.listen(0, '127.0.0.1', async () => {
      console.log(await row((f) => f(), (f) => ender.run(f), inDomain));
      console.log(await row((f) => store.run('writer', f), (f) => store.run('ender', f), () => store.getStore()));
      srv.close();
    });
  `,
  // What went before the connection is still on its way in 'connect': an end() there is told behind a tick.
  'end-at-connect.cjs': String.raw`
    const http = require('node:http');
    const srv = http.createServer((req, res) => req.resume().on('end', () => res.end('ok')));
    const row = (before) => new Promise((done) => {
      const out = [];
      const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent: false, method: 'POST' });
      req.on('response', (res) => res.resume()).on('finish', () => out.push('finish'));
      req.on('close', () => done(before + ': ' + out.join(', ')));
      req.on('socket', (socket) => socket.once('connect', () => {
        req.end(() => out.push('endcb'));
        process.nextTick(() => out.push('tick'));
      }));
      if (before === 'write') req.write('a');
      else req.flushHeaders();
    });
    srv.listen(0, '127.0.0.1', async () => {
      for (const before of ['write', 'flushHeaders']) console.log(await row(before));
      srv.close();
    });
  `,
  // A body past what a kernel takes at once (Linux: 4 MiB of tcp_wmem) is not written yet: the late write fails.
  'body-size.cjs': String.raw`
    const http = require('node:http');
    const row = (size, when) => new Promise((done) => {
      const out = [];
      const srv = http.createServer((req, res) => res.writeHead(413).end('no'));
      srv.listen(0, '127.0.0.1', () => {
        const agent = new http.Agent({ keepAlive: true });
        const body = Buffer.alloc(size, 'x');
        const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' }, (res) => {
          res.resume().on('end', () => {
            if (when === 'write') req.write(body);
            req.end(when === 'end' ? body : undefined);
            process.nextTick(() => {
              out.push('destroyed ' + req.destroyed);
              req.write('z');
            });
          });
        });
        req.on('finish', () => out.push('finish')).on('error', (e) => out.push('error ' + e.code));
        req.on('close', () => setImmediate(() => {
          agent.destroy();
          srv.closeAllConnections();
          srv.close(() => done(when + ' ' + size + ': ' + out.join(', ')));
        }));
        req.write(when === 'before' ? body : 'a');
      });
    });
    (async () => {
      for (const when of ['end', 'before']) for (const size of [1024, 65534, 10 * 1024 * 1024]) console.log(await row(size, when));
      console.log(await row(10 * 1024 * 1024, 'write'));
    })();
  `,
  // So many writes in one turn are more than one writev takes (1024 buffers, four to a chunk): the rest is still on its way.
  'many-writes.cjs': String.raw`
    const http = require('node:http');
    const srv = http.createServer((req, res) => res.writeHead(413).end('no'));
    srv.listen(0, '127.0.0.1', () => {
      const agent = new http.Agent({ keepAlive: true });
      const out = [];
      const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' }, (res) => {
        res.resume().on('end', () => {
          for (let i = 0; i < 600; i++) req.write('q');
          req.end();
          process.nextTick(() => {
            out.push('destroyed ' + req.destroyed);
            req.write('z');
          });
        });
      });
      req.on('error', (e) => out.push('error ' + e.code)).on('close', () => setImmediate(() => {
        console.log(out.join(', '));
        agent.destroy();
        srv.close();
      }));
      req.write('a');
    });
  `,
  // An answer that its connection's end ends: nothing is kept alive, the late write fails.
  'connection-ends-answer.cjs': String.raw`
    const http = require('node:http');
    const net = require('node:net');
    const answers = {
      'kept alive': 'HTTP/1.1 413 No\r\nConnection: keep-alive\r\nContent-Length: 2\r\n\r\nno',
      'no length': 'HTTP/1.1 413 No\r\nConnection: keep-alive\r\n\r\nno',
      'not chunked': 'HTTP/1.1 413 No\r\nConnection: keep-alive\r\nTransfer-Encoding: gzip\r\n\r\nno',
      'HTTP/1.0': 'HTTP/1.0 413 No\r\nContent-Length: 2\r\n\r\nno',
    };
    const row = (name) => new Promise((done) => {
      const out = [];
      const srv = net.createServer((socket) => socket.on('error', () => {}).once('data', () => socket.end(answers[name])));
      srv.listen(0, '127.0.0.1', () => {
        const agent = new http.Agent({ keepAlive: true });
        const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent, method: 'PUT' }, (res) => {
          res.resume().on('end', () => {
            req.end();
            process.nextTick(() => {
              out.push('destroyed ' + req.destroyed);
              req.write('z');
            });
          });
        });
        req.on('error', (e) => out.push('error ' + e.code)).on('close', () => setImmediate(() => {
          agent.destroy();
          srv.close(() => done(name + ': ' + out.join(', ')));
        }));
        req.write('a');
      });
    });
    (async () => {
      for (const name of Object.keys(answers)) console.log(await row(name));
    })();
  `,
  // An ordinary request on a connected socket: every callback once, in its order, ahead of the answer.
  'ordinary.cjs': String.raw`
    const http = require('node:http');
    const srv = http.createServer((req, res) => {
      let body = '';
      req.setEncoding('utf8').on('data', (c) => (body += c)).on('end', () => res.end(body));
    });
    srv.listen(0, '127.0.0.1', () => {
      const out = [];
      const cb = (name) => () => out.push(name);
      const req = http.request({ port: srv.address().port, host: '127.0.0.1', agent: false, method: 'POST' }, (res) => {
        res.setEncoding('utf8').on('data', (c) => out.push('answer ' + c));
      });
      req.on('finish', cb('finish')).on('close', () => setImmediate(() => {
        console.log(out.join(', '));
        srv.close();
      }));
      req.write('a', () => {
        out.push('cb a');
        req.write('b', cb('cb b'));
        req.write('c', cb('cb c'));
        setImmediate(() => {
          req.write('d', cb('cb d'));
          req.write('e', cb('cb e'));
          req.end('f', cb('endcb'));
        });
      });
    });
  `,
};

function liveNode(entry: string, code: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'rifty-c33-'));
  try {
    writeFileSync(join(dir, entry), code);
    return execFileSync(process.execPath, [entry], {
      cwd: dir,
      env: { PATH: process.env.PATH },
      encoding: 'utf8',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('after an early answer on a keep-alive agent the request ends as in Node: a late write is silent', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await gotoHarness(page);
  await bootOwner(page, {
    workspaceId: 'bu-http-early-answer-keep-alive',
    template: 'hidden-empty',
    persistence: 'ephemeral',
  });
  try {
    for (const [entry, code] of Object.entries(PROGRAMS)) {
      await writeOwnerFile(page, `/scratch/${entry}`, code);
      const run = await execLine(page, `node ${entry} | cat`);
      expect
        .soft([run.exit, run.out.replaceAll('\r\n', '\n')], entry)
        .toEqual([0, liveNode(entry, code)]);
    }
  } finally {
    await closeOwner(page);
  }
});
