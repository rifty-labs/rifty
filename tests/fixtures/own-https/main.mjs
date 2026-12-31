import { fork } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import https from 'node:https';
import { fileURLToPath } from 'node:url';
import axios from 'axios';
import got from 'got';
import { Agent, request, fetch as undiciFetch } from 'undici';
import WebSocket from 'ws';

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
/** A terminal gets its values in colour. */
const say = (who, value) => console.log(who, JSON.stringify(value));
const ca = readFileSync(here('./ca1-cert.pem'));
const items = Array.from({ length: 20_000 }, (_, i) => i);
const child = fork(here('./server.mjs'));
const [port] = await once(child, 'message');
const base = `https://localhost:${port}`;
const servername = 'agent1';
const httpsAgent = new https.Agent({ ca, servername, keepAlive: true });
const get = (path, options) =>
  new Promise((ok) => {
    https
      .get(`${base}${path}`, options, async (res) => {
        let text = '';
        for await (const part of res) text += part;
        ok(`${res.statusCode} ${text}`);
      })
      .on('error', (error) => ok(error.code));
  });
say('https', await get('/hello?name=a', { agent: httpsAgent }));
say('https', await get('/stream', { agent: httpsAgent }));
say('https, no ca', await get('/hello', {}));
say('axios', (await axios.get(`${base}/hello?name=b`, { httpsAgent })).data);
say('axios', (await axios.post(`${base}/echo`, { items }, { httpsAgent })).data);
say('got', await got(`${base}/hello?name=c`, { https: { rejectUnauthorized: false } }).json());
const dispatcher = new Agent({ connect: { ca, servername } });
say('undici', await (await request(`${base}/hello?name=d`, { dispatcher })).body.json());
say('undici fetch', await (await undiciFetch(`${base}/stream`, { dispatcher })).text());
await dispatcher.close();
const ws = new WebSocket(`wss://localhost:${port}`, { ca, servername });
await once(ws, 'open');
ws.send('hi');
say('ws', String((await once(ws, 'message'))[0]));
ws.close();
await once(ws, 'close');
httpsAgent.destroy();
child.send('stop');
say('exit', (await once(child, 'exit'))[0]);
