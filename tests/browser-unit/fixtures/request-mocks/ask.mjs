import http from 'node:http';
import https from 'node:https';
import axios from 'axios';

export function byHttp(url, { method = 'GET', headers, body, agent, signal } = {}) {
  return new Promise((done, fail) => {
    const seen = [];
    const from = url.startsWith('https:') ? https : http;
    const req = from.request(url, { method, headers, agent, signal }, async (res) => {
      seen.push('response');
      try {
        let text = '';
        for await (const chunk of res.setEncoding('utf8')) text += chunk;
        done({ status: res.statusCode, type: res.headers['content-type'], text, seen: `${seen}` });
      } catch (error) {
        fail(error);
      }
    });
    req.on('socket', (socket) => {
      seen.push('socket');
      if (socket.connecting) socket.once('connect', () => seen.push('connect'));
    });
    req.on('finish', () => seen.push('finish'));
    req.on('error', fail);
    req.end(body);
  });
}

/** To a server: `'connect'` comes there as compat `http.md` says, not where Node has it. */
export async function through(url, options) {
  const { seen: _, ...answer } = await byHttp(url, options);
  return answer;
}

export async function byFetch(url, init) {
  const res = await fetch(url, init);
  return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
}

export async function byAxios(url, config) {
  const { status, headers, data } = await axios({ url, ...config });
  return { status, type: headers['content-type'], data };
}

export async function timed(ask, atLeast) {
  const start = performance.now();
  const { status } = await ask;
  return { status, waited: performance.now() - start >= atLeast - 2 };
}

/** A server of the program's own, which no mock answers for. */
export async function ownServer() {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    res.setHeader('content-type', 'text/plain');
    res.end(`real ${req.method} ${req.url} ${body}`);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${server.address().port}`;
}

const say = ({ name, code, message, cause }) =>
  `${name} ${code ?? ''} ${String(message).split('\n')[0]}${cause ? ` <- ${say(cause)}` : ''}`;

/** One line per case: its result or its error. */
export async function run(cases) {
  const left = [];
  process.on('uncaughtException', (error) => left.push(`uncaught ${say(error)}`));
  process.on('unhandledRejection', (error) => left.push(`unhandled ${say(error)}`));
  for (const [name, body] of Object.entries(cases)) {
    const line = await (async () => JSON.stringify(await body()))().catch(
      (error) => `throws ${say(error)}`,
    );
    console.log(
      [`${name}: ${line}`, ...left.splice(0)].join('\n  ').replaceAll(/127\.0\.0\.1:\d+/g, 'own'),
    );
  }
  process.exit();
}
