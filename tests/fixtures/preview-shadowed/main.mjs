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
      // Frames sent one after another may come in one piece.
      for (let from = 0; from < data.length; ) {
        const [head, size] = [data[from] & 15, data[from + 1] & 127];
        const mask = data.subarray(from + 2, from + 6);
        const body = data.subarray(from + 6, from + 6 + size);
        socket.write(
          frame(
            head,
            body.map((byte, at) => byte ^ mask[at % 4]),
          ),
        );
        from += 6 + size;
      }
    });
  })
  .listen(Number(process.argv[2]), () => console.log('up'));
