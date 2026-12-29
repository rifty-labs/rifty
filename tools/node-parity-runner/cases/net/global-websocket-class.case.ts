/**
 * The global `WebSocket` is one class from the start: a method a program took, wrapped or froze before its
 * first socket, an address read once, a connection begun inside the constructor.
 */
import type { ParityCase } from '../../src/types.ts';

const program = String.raw`
const net = require('node:net');
const { AsyncLocalStorage } = require('node:async_hooks');
const { close } = WebSocket.prototype;
const { get: state } = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'readyState');
WebSocket.prototype.close = function (...args) { console.log('patched'); return close.apply(this, args); };
Object.freeze(WebSocket.prototype);

const url = 'ws://127.0.0.1:2';
const first = new WebSocket(url);
console.log(first.readyState, state.call(first), first.close === WebSocket.prototype.close);
close.call(first);
console.log(first.readyState);
first.close();

let asked = 0;
const twice = new WebSocket({ toString: () => (++asked === 1 ? url : 'ws://127.0.0.1:2/again') });
console.log(asked, twice.url);
twice.close();
try { new WebSocket({ toString() { asked++; throw new Error('no address'); } }); }
catch ({ message }) { console.log(asked, message); }

const { get } = WeakMap.prototype;
WeakMap.prototype.get = () => { throw new Error('theirs'); };
console.log(first.readyState, twice.readyState);
WeakMap.prototype.get = get;

const moved = new URL('ws://outside.invalid:2');
const late = new WebSocket(moved, { get protocols() { asked++; moved.href = url; return []; } });
console.log(asked, late.url);
late.close();

const { connect } = net.Socket.prototype;
const connects = (address) => {
  let count = 0;
  net.Socket.prototype.connect = function (...args) { count++; return connect.apply(this, args); };
  const ws = new WebSocket(address);
  net.Socket.prototype.connect = connect;
  return new Promise((done) => { ws.onclose = ({ code }) => done(console.log(JSON.stringify(address), ws.url, count, code)); });
};
(async () => {
  for (const address of [url, 'w\ts://127.0.0.1:2', '\x01 WS://127.1:2/\n', 'http://[::1]:2']) await connects(address);

  const store = new AsyncLocalStorage();
  await new Promise((done) => store.run('mine', () => {
    const ws = new WebSocket(url);
    ws.onerror = () => console.log('error', store.getStore());
    ws.onclose = () => done(console.log('close', store.getStore()));
  }));

  const dispatcher = (answer) => ({ dispatch(options, handler) { console.log('dispatch'); return answer(handler); } });
  const failed = new WebSocket(url, { dispatcher: dispatcher((handler) => { handler.onError(new Error('mine')); return false; }) });
  console.log('constructed');
  await new Promise((done) => { failed.onclose = ({ code }) => done(console.log('closed', code)); });
  const stopped = new WebSocket(url, { dispatcher: dispatcher((handler) => { handler.onConnect(() => console.log('abort')); return true; }) });
  stopped.onclose = ({ code }) => console.log('closed', code);
  stopped.close();
  // Nothing of it holds the process.
  new WebSocket(url, { dispatcher: dispatcher(() => true) });
})();
`;

const c: ParityCase = {
  kind: 'child-worker',
  expectedPhysicalWorkers: 1,
  setup: { files: { 'program.cjs': program } },
  code: `require('node:child_process').fork('program.cjs').on('close', (code) => console.log('exit', code));`,
};

export default c;
