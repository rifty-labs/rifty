// Bodies `http.request` sends to a host outside; the server answers what it got.
import { once } from 'node:events';
import { createReadStream, writeFileSync } from 'node:fs';
import http from 'node:http';
import axios from 'axios';
import FormData from 'form-data';

const [, , origin] = process.argv;
const show = async (name, run) => {
  try {
    console.log(name, await run());
  } catch (error) {
    console.log(name, error.code ?? error.message);
  }
};
/** What `send` writes, and the answer to it. */
const post = async (send, { method = 'POST', headers } = {}) => {
  const req = http.request(`${origin}/echo`, { method, headers });
  const answer = once(req, 'response');
  await Promise.all([answer, send(req)]);
  let text = '';
  for await (const part of (await answer)[0].setEncoding('utf8')) text += part;
  return text;
};
const part = Buffer.alloc(64 * 1024, 'a');

await show('end', () => post((req) => req.end('x')));
await show('write, end', () =>
  post((req) => {
    req.write('x');
    req.end('y');
  }),
);
await show('nothing', () => post((req) => req.end()));
await show('DELETE', () => post((req) => req.end(), { method: 'DELETE' }));
await show('its length told', () =>
  post((req) => req.end('hello'), { headers: { 'content-length': 5 } }),
);
writeFileSync('big', Buffer.alloc(5_000_000, 'b'));
await show('a file piped', () => post((req) => createReadStream('big').pipe(req)));
await show('drain', async () => {
  let drains = 0;
  let told = 0;
  const text = await post(async (req) => {
    for (let i = 0; i < 40; i++)
      if (!req.write(part, () => told++)) {
        await once(req, 'drain');
        drains++;
      }
    req.end();
  });
  return `${text} ${drains > 0} ${told}`;
});
await show('a buffer used again', () =>
  post((req) => {
    const buffer = Buffer.from('hello');
    req.write(buffer, () => {
      buffer.fill(97);
      req.end('!');
    });
  }),
);
await show("a program's own Response", async () => {
  const { Response } = globalThis;
  globalThis.Response = class {};
  try {
    return await post((req) => req.end('str'));
  } finally {
    globalThis.Response = Response;
  }
});
const form = new FormData();
form.append('name', 'value');
form.append('file', createReadStream('big'), 'big');
await show('axios form', async () => {
  const { data } = await axios.post(`${origin}/form`, form);
  return JSON.stringify(data);
});
await show('axios JSON', async () => (await axios.post(`${origin}/echo`, { a: 1 })).data);
await show('axios 307', async () => (await axios.post(`${origin}/moved`, 'again')).data);

const never = http.request(`${origin}/never`, { method: 'POST' }).on('error', () => {});
never.write('half');
await new Promise((resolve) => setTimeout(resolve, 50));
never.destroy();
await new Promise((resolve) => never.on('close', resolve));
console.log('left before its end');

// Nothing but the request holds the process now.
const last = http.request(`${origin}/echo`, { method: 'POST', agent: false }, (res) =>
  res.on('data', (text) => console.log('held', String(text))),
);
last.write('a', () => setTimeout(() => last.end('b'), 100).unref());
