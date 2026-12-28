/**
 * What a request over a socket of the program's own keeps once it is over: neither the bytes it sent nor
 * the async context it was read in, as live Node v24.16.0 with `--expose-gc`. The rest: parity
 * `http/own-socket*` (GC is not reachable from a case).
 * And what a parser does where Node has no answer to compare with: closed while it parses (Node reads the
 * freed one), a body left open by an `execute` in its own `kOnBody` (Node aborts).
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import '@riftydev/net/register-builtins';
import { createModuleLoader } from '@riftydev/runtime-js/loader';
import { MemoryFsSync } from '@riftydev/vfs/internal';
import { expect, it } from 'vitest';

setFlagsFromString('--expose-gc');
const gc = runInNewContext('gc') as () => void;

const PROGRAM = `
  const http = require('node:http');
  const { Duplex } = require('node:stream');
  const { AsyncLocalStorage } = require('node:async_hooks');
  const context = new AsyncLocalStorage();
  function open(later) {
    const wire = new Duplex({
      read() {},
      write(chunk, encoding, done) { done(); if (chunk.length === 1 << 20) this.push('HTTP/1.1 204 No Content\\r\\n\\r\\n'); },
      final(done) { this.push(null); done(); },
    });
    const req = http.request({ method: 'POST', createConnection: later ? (_, done) => void setImmediate(done, null, wire) : () => wire }, (res) => res.resume());
    return { req, closed: new Promise((resolve, reject) => req.on('error', reject).on('close', resolve)) };
  }
  exports.send = (later) => {
    const store = {};
    const body = Buffer.alloc(1 << 20);
    const { req, closed } = context.run(store, open, later);
    req.end(body);
    return { req, closed, refs: { store: new WeakRef(store), body: new WeakRef(body) } };
  };
`;

it.each([
  ['at once', false],
  ['later', true],
])('a socket given %s', async (_, later) => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}', '/work/main.js': PROGRAM });
  const { send } = createModuleLoader(vfs, { cwd: '/work' }).require('./main.js', '/work/x.js') as {
    send(later: boolean): {
      req: { finished: boolean };
      closed: Promise<void>;
      refs: Record<'store' | 'body', WeakRef<object>>;
    };
  };
  const { req, closed, refs } = send(later);
  await closed;
  for (let i = 0; i < 20 && (refs.body.deref() || refs.store.deref()); i++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    gc();
  }
  expect({ body: !!refs.body.deref(), context: !!refs.store.deref() }).toEqual({
    body: false,
    context: false,
  });
  // The program still holds the request.
  expect(req.finished).toBe(true);
});

const NESTED = `
  const { HTTPParser } = require('_http_common');
  const EVENTS = ['kOnMessageBegin', 'kOnHeadersComplete', 'kOnBody', 'kOnMessageComplete'];
  const answer = (body) => Buffer.from('HTTP/1.1 200 OK\\r\\nContent-Length: ' + body.length + '\\r\\n\\r\\n' + body);
  function parser(log, name, at = {}) {
    const made = new HTTPParser();
    made.initialize(HTTPParser.RESPONSE, {});
    for (const event of EVENTS) made[HTTPParser[event] | 0] = (data) => {
      log.push(name + ' ' + event.slice(3) + (event === 'kOnBody' ? ' ' + data : ''));
      at[event]?.();
    };
    return made;
  }
  exports.EVENTS = EVENTS;
  /** In \`event\` of the outer parser the inner one parses; in a callback of that the outer is closed. */
  exports.nested = (event) => {
    const log = [];
    const next = [];
    const outer = parser(log, 'outer', { [event]() {
      parser(log, 'inner', { kOnHeadersComplete() {
        outer.close();
        for (const name of ['next', 'last']) next.push(parser(log, name));
      } }).execute(answer('in'));
    } });
    const sizes = [outer.execute(answer('out')), ...next.map((made) => made.execute(answer('new')))];
    return { log: log.filter((line) => !line.startsWith('inner')), sizes, closed: outer.execute(answer('no')) };
  };
`;

it('a parser closed by a callback of another, inside its own, parses to the end', () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}', '/work/main.js': NESTED });
  const { EVENTS, nested } = createModuleLoader(vfs, { cwd: '/work' }).require(
    './main.js',
    '/work/x.js',
  ) as { EVENTS: string[]; nested(event: string): unknown };
  const whole = (name: string, body: string) =>
    ['MessageBegin', 'HeadersComplete', `Body ${body}`, 'MessageComplete'].map(
      (event) => `${name} ${event}`,
    );
  for (const event of EVENTS)
    expect(nested(event), event).toEqual({
      log: [...whole('outer', 'out'), ...whole('next', 'new'), ...whole('last', 'new')],
      sizes: [41, 41, 41],
      closed: undefined,
    });
});

const REENTERED = `
  const { HTTPParser } = require('_http_common');
  const head = 'HTTP/1.1 200 OK\\r\\nTransfer-Encoding: chunked\\r\\n\\r\\n';
  exports.reentered = () => {
    const bodies = [];
    const parser = new HTTPParser();
    parser.initialize(HTTPParser.RESPONSE, {});
    parser[HTTPParser.kOnBody | 0] = (data) => {
      if (bodies.push(String(data)) === 1) parser.execute(Buffer.from(head + '9\\r\\nabc'));
    };
    const { code, reason } = parser.execute(Buffer.from(head + '5\\r\\nouter\\r\\n'));
    return { bodies, code, reason };
  };
`;

it('a body left open by an execute in its own kOnBody is refused', () => {
  const vfs = new MemoryFsSync();
  vfs.loadFixture({ '/work/package.json': '{}', '/work/main.js': REENTERED });
  const { reentered } = createModuleLoader(vfs, { cwd: '/work' }).require(
    './main.js',
    '/work/x.js',
  ) as { reentered(): unknown };
  expect(reentered()).toEqual({
    bodies: ['outer', 'abc'],
    code: 'HPE_USER',
    reason: 'execute() inside a callback left a body open',
  });
});
