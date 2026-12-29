import net from 'node:net';
import { REST, Routes } from 'discord.js';
import { Agent, request } from 'undici';

const origin = process.argv[2];
const { host, hostname, port } = new URL(origin);
const dispatcher = new Agent();
const got = await request(`${origin}/json`, { dispatcher });
console.log(`undici ${got.statusCode} ${await got.body.text()}`);
const posted = await request(`${origin}/echo`, { method: 'POST', body: 'sent', dispatcher });
console.log('undici post', await posted.body.text());
const refused = await request(`${origin}/closed`, { dispatcher }).catch((error) => error);
console.log('no CORS', refused.name, refused.message.replace(origin, 'ORIGIN'));
process.removeAllListeners('warning');
const told = [];
process.on('warning', ({ code, message }) =>
  told.push(`${code} ${message.replace(origin, 'ORIGIN').slice(0, 28)}`),
);
for (const path of ['/closed', '/moved']) {
  const { name, message, cause } = await fetch(origin + path).catch((error) => error);
  console.log(
    'fetch',
    path,
    name,
    message,
    '|',
    cause?.message.replace(origin, 'ORIGIN').slice(0, 33),
  );
}
await new Promise((resolve) => setTimeout(resolve));
console.log(told.join());

const rest = new REST({ api: origin }).setToken('token');
console.log('discord.js', JSON.stringify(await rest.get(Routes.user())));

const socket = net.connect(port, hostname).setEncoding('latin1');
const statuses = [];
for (const connection of ['keep-alive', 'close'])
  await new Promise((resolve) => {
    let text = '';
    socket.on('data', function data(part) {
      text += part;
      if (!text.endsWith('\r\n0\r\n\r\n')) return;
      statuses.push(
        text.slice(0, text.indexOf('\r\n')),
        text.includes(`connection: ${connection}`),
      );
      socket.off('data', data);
      resolve();
    });
    socket.write(`GET /json HTTP/1.1\r\nHost: ${host}\r\nConnection: ${connection}\r\n\r\n`);
  });
console.log(`bytes ${statuses.join(', ')}`);
