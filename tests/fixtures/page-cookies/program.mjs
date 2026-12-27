// Asks the origin of the page rifty is open on which cookies it got.
import http from 'node:http';
import net from 'node:net';

const url = new URL(process.argv[2]);
const say = (name, cookies) => console.log(`${name}: ${cookies || 'none'}`);
const text = async (stream) => {
  let all = '';
  for await (const part of stream) all += part;
  return all;
};

const cookies = (answer) => /cookies=(.*?);;/.exec(answer)[1];
say(
  'http.get',
  cookies(await new Promise((resolve) => http.get(url, (res) => resolve(text(res))))),
);
const socket = net.connect(url.port, url.hostname);
socket.write(`GET ${url.pathname} HTTP/1.1\r\nHost: ${url.host}\r\nConnection: close\r\n\r\n`);
say('net.Socket', cookies(await text(socket)));
say('fetch', cookies(await (await fetch(url)).text()));
for (const [name, to] of Object.entries({
  '': url.href,
  ', another port': process.argv[3],
  ', the parent domain': process.argv[4],
})) {
  const ws = new WebSocket(to.replace('http', 'ws'));
  const answer = await new Promise((resolve, reject) => {
    ws.onmessage = ({ data }) => resolve(data);
    ws.onerror = reject;
  });
  say(`WebSocket${name}`, cookies(answer));
  ws.close();
}
process.exit();
