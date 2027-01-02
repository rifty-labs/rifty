import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const dir = fileURLToPath(new URL('./http-requests/', import.meta.url));
export const requestFiles = Object.fromEntries(
  ['server.mjs', 'table.mjs'].map((name) => [name, readFileSync(`${dir}${name}`, 'utf8')]),
);

const byName = (out: string) =>
  new Map(
    out
      .split(/\r?\n/)
      .map((line) => line.split(' => ') as [string, string])
      .filter(([name]) => name),
  );

/** The lines of `out` that are not the live Node's, of the same table against `mode`. */
export async function notNodes(out: string, mode: string): Promise<Record<string, unknown>> {
  const run = promisify(execFile)(process.execPath, ['table.mjs', mode], { cwd: dir });
  const node = byName((await run).stdout);
  const rifty = byName(out);
  const names = new Set([...node.keys(), ...rifty.keys()]);
  return Object.fromEntries(
    [...names]
      .filter((name) => rifty.get(name) !== node.get(name))
      .map((name) => [name, rifty.get(name) ?? 'no line']),
  );
}

/** Of a host outside: the same server, open to any origin. */
export async function outsideTable() {
  const { answer } = await import(`${dir}server.mjs`);
  const server = createServer((req, res) => {
    const { headers } = req;
    res.setHeader('access-control-allow-origin', '*');
    if (!headers['access-control-request-method']) return answer(req, res);
    res.setHeader('access-control-allow-methods', headers['access-control-request-method']);
    res.setHeader('access-control-allow-headers', headers['access-control-request-headers'] ?? '*');
    res.writeHead(204).end();
  });
  server.keepAliveTimeout = 500;
  return server;
}

const refused = (feature: string): string => `NotImplementedError Not implemented: ${feature}`;
const each = (names: string[], told: string): Record<string, string> =>
  Object.fromEntries(names.map((name) => [name, told]));
const bodies = (method: string): string[] =>
  ['length', 'end', 'write', 'chunked'].map((how) => `body ${how} ${method}`);
const FETCHED = 'accept=*/*|accept-encoding=gzip, deflate|accept-language=*|connection=keep-alive';
const ANSWERED = '200 "OK" connection|keep-alive|transfer-encoding';

/** What differs from Node on the way to a server of the project. */
export const PROJECT: Record<string, string> = {
  'method CONNECT': refused('http.request.method'),
  // The same from a `net.Server`: its client hears it.
  'raw trailers': refused('http.ServerResponse.addTrailers'),
  'raw upgrade': refused('http.ServerResponse.status.101'),
  'answer trailers': 'Error ECONNRESET socket hang up',
  // By name at its server: an upgrade needs a connection of bytes.
  'answer upgrade': 'Error ECONNRESET socket hang up',
  'bytes two': refused('net.Socket.write.pipelining'),
  // The program's `fetch` has a fetch `Request` and `Response`: names in lower case, sorted.
  'fetch 600': 'SocketError UND_ERR_SOCKET other side closed',
  'fetch GET dots': `${ANSWERED} "GET ~ /b?q=%27x%27 ~ ${FETCHED}|sec-fetch-mode=cors|user-agent=node|x-case=V ~ "`,
  'fetch POST': `${ANSWERED} "POST ~ / ~ ${FETCHED}|content-length=4|content-type=text/plain;charset=UTF-8|sec-fetch-mode=cors|user-agent=node|x-two=1, 2 ~ body"`,
  'fetch raw early': 'RangeError init["status"] must be in the range of 200 to 599, inclusive.',
  'fetch raw names': `200 "OK" content-length "[\\"x-case: V\\",\\"0\\\\r\\\\n\\\\r\\\\n\\"]"`,
};

/** Without COI a handshake reaches no other process. */
export const NO_COI_OTHER: Record<string, string> = {
  ...PROJECT,
  ...each(
    ['handshake /a#b', 'handshake /a\\b', 'handshake /a/../b', 'handshake ?x'],
    refused('http.ClientRequest.upgrade'),
  ),
};

/** And to one outside: a browser sends it. */
export const OUTSIDE: Record<string, string> = {
  // It would ask for another address, or has no way to ask.
  ...each(
    [
      ...'/a\\b /a?b#c /a#c ?q=1 a/b * http://far.test/x'.split(' ').map((path) => `path ${path}`),
      'path OPTIONS *',
    ],
    refused('http.request.path'),
  ),
  // It resolves dots.
  ...Object.fromEntries(
    Object.entries({
      '/a/../b': '/b',
      '/../../etc/passwd': '/etc/passwd',
      '/%2e%2e/x': '/x',
      '/a/%2E%2e/b': '/b',
      '/a/./b': '/a/b',
      '/a/.': '/a/',
      '/a/..': '/',
    }).map(([path, asked]) => [`path ${path}`, `200 "OK" "GET ~ ${asked} ~  ~ "`]),
  ),
  // It writes these by percent.
  'path /a|b': '200 "OK" "GET ~ /a%7Cb ~  ~ "',
  'path /a"b<c>': '200 "OK" "GET ~ /a%22b%3Cc%3E ~  ~ "',
  "path /a?q='x'": '200 "OK" "GET ~ /a?q=%27x%27 ~  ~ "',
  'path /a{b}`^': '200 "OK" "GET ~ /a%7Bb%7D%60%5E ~  ~ "',
  ...each(
    ['method TRACE', 'method TRACK', 'method CONNECT', ...bodies('TRACE')],
    refused('http.request.method'),
  ),
  ...each([...bodies('GET'), ...bodies('HEAD')], refused('http.request.body')),
  // Node sends a body no header tells of, a server answers 400: the browser tells of it.
  ...each(['body end DELETE', 'body write DELETE'], '200 "OK" "DELETE ~ / ~  ~ body"'),
  ...each(['body end OPTIONS', 'body write OPTIONS'], '200 "OK" "OPTIONS ~ / ~  ~ body"'),
  expect: refused('http.request.expect'),
  'expect information': refused('http.request.expect'),
  'expect goes on': '200 "OK" "POST ~ / ~  ~ body"',
  // Its preflight fails on a method the server's parser does not know.
  ...each(
    [
      'method FOO',
      'method FOO made known',
      ...[100, 101, 102, 103, 199].map((status) => `status ${status}`),
    ],
    'TypeError http://outside.localhost:PORT: Failed to fetch',
  ),
  'status 205': '205 "Reset Content" ""',
};
