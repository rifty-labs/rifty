// Pages, and WebSockets by hand: text frames under 126 bytes, sent back.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const frame = (opcode, body) => Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body]);
// A page whose first script declares a name the browser gives; a later one opens a socket with it.
const declared = {
  own: 'const address = AT;',
  URL: 'const URL = AT;',
  EventTarget: 'class EventTarget {}',
  Object: 'const Object = { id: 42 };',
  BroadcastChannel: 'let BroadcastChannel = 1;',
  function: 'function URL() {}',
  origin: "var origin = 'http://api.example';",
  originFunction: 'function origin() {}',
  // Every name its window has, its own or inherited, that a script may declare: but the two it uses.
  every: `(() => {
    const names = new Set();
    for (let on = window; on; on = Object.getPrototypeOf(on))
      for (const name of Object.getOwnPropertyNames(on))
        if (/^[A-Za-z_$][\\w$]*$/.test(name) && Object.getOwnPropertyDescriptor(window, name)?.configurable !== false) names.add(name);
    const script = document.createElement('script');
    script.textContent = 'let ' + [...names].filter((name) => !['WebSocket', 'parent'].includes(name)).join(', ') + ';';
    document.head.append(script);
  })();`,
};
const opened = (address) => `const ws = new WebSocket(${address});
ws.onopen = () => ws.send('hi');
ws.onmessage = (e) => { parent.postMessage(e.data, '*'); ws.close(); };
ws.onclose = (e) => parent.postMessage('close ' + e.code, '*');`;
const page = (name, host) => {
  const at = JSON.stringify(`ws://${host}/echo`);
  const first = declared[name].replace('AT', at);
  const second = `try { ${opened(name === 'own' ? 'address' : name === 'URL' ? 'URL' : at)} } catch (e) { parent.postMessage('throw ' + e.name + ' ' + e.message, '*'); }`;
  return `<!doctype html><script>${first}</script><script>${second}</script>`;
};
http
  .createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    const name = new URL(req.url, 'http://x').searchParams.get('declared');
    res.end(name ? page(name, req.headers.host) : readFileSync('page.html'));
  })
  .on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + GUID);
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept.digest('base64')}\r\n\r\n`,
    );
    socket.on('error', () => {});
    socket.on('data', (data) => {
      const body = data
        .subarray(6, 6 + (data[1] & 127))
        .map((byte, at) => byte ^ data[2 + (at % 4)]);
      socket.write(frame(data[0] & 15, body));
    });
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
