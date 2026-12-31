import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createSecureServer } from 'node:http2';
import { join } from 'node:path';

/** Chromium streams a POST over HTTP/2 only. `https://git.test:<port>` is Git's CGI on loopback. */
export const GIT_TEST = {
  launchOptions: { args: ['--host-resolver-rules=MAP git.test 127.0.0.1', '--no-proxy-server'] },
  ignoreHTTPSErrors: true,
};

/** Serves the bare repositories in `home`; one takes a push by its `http.receivepack`. */
export function gitServer(home: string) {
  const key = join(home, 'git.key');
  const cert = join(home, 'git.crt');
  const subject = ['-subj', '/CN=git.test', '-days', '1'];
  const files = ['-keyout', key, '-out', cert];
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', ...subject, ...files], {
    stdio: 'pipe',
  });
  return createSecureServer(
    { key: readFileSync(key), cert: readFileSync(cert) },
    async (req, res) => {
      const url = new URL(req.url, 'https://git.test');
      // Also serve as the trusted git proxy for host.test.
      url.pathname = url.pathname.replace(/^\/host\.test\//, '/');
      res.setHeader('access-control-allow-origin', '*');
      res.setHeader('access-control-allow-headers', '*');
      res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
      if (req.method === 'OPTIONS') return res.end();
      if (!/^\/\w+\.git\/(info\/refs|git-(upload|receive)-pack)$/.test(url.pathname)) {
        res.statusCode = 404;
        return res.end();
      }
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const input = Buffer.concat(chunks);
      const response = execFileSync('git', ['http-backend'], {
        input,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          GIT_CONFIG_NOSYSTEM: '1',
          GIT_PROJECT_ROOT: home,
          GIT_HTTP_EXPORT_ALL: '1',
          PATH_INFO: url.pathname,
          QUERY_STRING: url.search.slice(1),
          REQUEST_METHOD: req.method,
          CONTENT_TYPE: req.headers['content-type'] ?? '',
          CONTENT_LENGTH: String(input.length),
        },
      });
      const split = response.indexOf('\r\n\r\n');
      const type = /Content-Type: ([^\r\n]+)/i.exec(response.subarray(0, split).toString())?.[1];
      if (type) res.setHeader('content-type', type);
      res.end(response.subarray(split + 4));
    },
  );
}
